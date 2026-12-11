import { Router } from "express";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { HttpError } from "../../lib/http-error.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { enqueueJob, hasActiveJobs } from "../../orchestrator/queue.js";
import {
  consumeDriveOAuthState,
  createDriveOAuthState,
  driveAuthorizationUrl,
  driveConnectionExists,
  ensureDriveConfigured,
  failDriveOAuthState,
  getDriveConnection,
  getWorkspaceName,
  isDriveConfigured,
  removeDriveConnection,
  completeDriveOAuth,
  workspaceDriveReturnUrl,
} from "../../integrations/drive/client.js";

export const workspaceDriveRouter = Router({ mergeParams: true });
export const driveOAuthRouter = Router();

workspaceDriveRouter.use(requireAuth);

workspaceDriveRouter.get(
  "/",
  requireRole("owner"),
  handle(async (req, res) => {
    const access = req.workspace!;
    const connection = await getDriveConnection(access.id);
    const [assets, deliverables] = await Promise.all([
      supabaseAdmin.from("assets").select("drive_backup_status").eq("workspace_id", access.id).is("deleted_at", null),
      supabaseAdmin.from("deliverables").select("drive_backup_status").eq("workspace_id", access.id),
    ]);
    if (assets.error || deliverables.error) throw new HttpError(500, "drive_status_failed", "No se pudo leer el estado del respaldo");
    const statuses = [...(assets.data ?? []), ...(deliverables.data ?? [])].map((row) => row.drive_backup_status as string);
    res.json({
      configured: isDriveConfigured(),
      connected: Boolean(connection),
      accountEmail: connection?.account_email ?? null,
      folderUrl: connection?.folder_url ?? null,
      backup: {
        total: statuses.length,
        succeeded: statuses.filter((status) => status === "succeeded").length,
        pending: statuses.filter((status) => status === "pending").length,
        failed: statuses.filter((status) => status === "failed").length,
      },
    });
  }),
);

workspaceDriveRouter.post(
  "/connect",
  requireRole("owner"),
  handle(async (req, res) => {
    ensureDriveConfigured();
    const access = req.workspace!;
    const state = await createDriveOAuthState(access.id, req.auth!.userId);
    res.json({ authorizationUrl: driveAuthorizationUrl(state) });
  }),
);

workspaceDriveRouter.post(
  "/backup",
  requireRole("owner"),
  handle(async (req, res) => {
    const access = req.workspace!;
    if (!(await driveConnectionExists(access.id))) {
      throw new HttpError(409, "drive_not_connected", "Conecta Google Drive antes de iniciar el respaldo");
    }
    if (await hasActiveJobs(access.id)) throw new HttpError(409, "pipeline_busy", "Espera a que termine el proceso actual antes de respaldar");
    const job = await enqueueJob({
      workspaceId: access.id,
      requestedBy: req.auth!.userId,
      stage: "drive_backup",
      idempotencyKey: `drive-backup:${Date.now()}`,
    });
    if (!job) throw new HttpError(409, "duplicate_request", "Esta solicitud ya fue registrada");
    res.status(202).json({ job });
  }),
);

workspaceDriveRouter.delete(
  "/",
  requireRole("owner"),
  handle(async (req, res) => {
    await removeDriveConnection(req.workspace!.id);
    res.status(204).end();
  }),
);

driveOAuthRouter.get(
  "/callback",
  handle(async (req, res) => {
    const stateValue = typeof req.query.state === "string" ? req.query.state : "";
    if (!stateValue) {
      res.redirect(workspaceDriveReturnUrl("", "error"));
      return;
    }
    const state = await consumeDriveOAuthState(stateValue);
    if (!state) {
      res.redirect(workspaceDriveReturnUrl("", "error"));
      return;
    }
    if (typeof req.query.error === "string" || typeof req.query.code !== "string") {
      res.redirect(workspaceDriveReturnUrl(state.workspace_id, "error"));
      return;
    }

    try {
      const name = await getWorkspaceName(state.workspace_id);
      await completeDriveOAuth(req.query.code, state, name);
      const job = await enqueueJob({
        workspaceId: state.workspace_id,
        requestedBy: state.user_id,
        stage: "drive_backup",
        idempotencyKey: `drive-connect:${state.workspace_id}:${Date.now()}`,
      });
      if (!job) throw new Error("No se pudo encolar el primer respaldo de Drive");
      res.redirect(workspaceDriveReturnUrl(state.workspace_id, "connected"));
    } catch (error) {
      await failDriveOAuthState(state.workspace_id);
      console.error("drive oauth callback failed", error instanceof Error ? error.message : "unknown error");
      res.redirect(workspaceDriveReturnUrl(state.workspace_id, "error"));
    }
  }),
);
