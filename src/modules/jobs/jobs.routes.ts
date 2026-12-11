import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { HttpError } from "../../lib/http-error.js";
import { intQuery, uuidParam } from "../../lib/params.js";
import { supabaseAdmin } from "../../db/supabase.js";
import {
  assertQuota,
  enqueueJob,
  hasActiveJobs,
  renderQuotaAvailable,
  setWorkspaceStatus,
} from "../../orchestrator/queue.js";
import { storyPlans } from "../../db/repositories.js";

export const jobsRouter = Router({ mergeParams: true });

jobsRouter.use(requireAuth);

const startJobSchema = z
  .object({
    stage: z.enum(["analysis", "storyboard", "render"]).default("analysis"),
    idempotencyKey: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

jobsRouter.post(
  "/",
  requireRole("owner", "editor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const body = startJobSchema.parse(req.body ?? {});

    if (await hasActiveJobs(access.id)) {
      throw new HttpError(409, "pipeline_busy", "Ya hay un proceso en curso para este espacio");
    }

    const workspace = await supabaseAdmin.from("workspaces").select("max_renders").eq("id", access.id).single();
    raise(workspace.error, { status: 500, code: "workspace_query_failed", message: "No se pudo leer el espacio" });

    if (body.stage === "analysis") {
      const { count, error } = await supabaseAdmin
        .from("assets")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", access.id)
        .is("deleted_at", null)
        .in("status", ["uploaded", "analyzing", "ready"]);
      raise(error, { status: 500, code: "asset_query_failed", message: "No se pudieron leer los archivos" });
      if ((count ?? 0) === 0) {
        throw new HttpError(400, "no_assets", "Sube al menos un recuerdo antes de procesar");
      }
    }

    if (body.stage === "render") {
      const plan = await storyPlans.latestApproved(access.id);
      if (!plan) throw new HttpError(409, "no_approved_plan", "No hay una historia aprobada");
      assertQuota(await renderQuotaAvailable(access.id, workspace.data?.max_renders as number));
    }

    if (body.stage === "storyboard") {
      const analyzed = await supabaseAdmin
        .from("jobs")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", access.id)
        .eq("stage", "analysis")
        .eq("status", "succeeded");
      if ((analyzed.count ?? 0) === 0) {
        throw new HttpError(409, "no_analysis", "Primero debe completarse el analisis");
      }
    }

    const job = await enqueueJob({
      workspaceId: access.id,
      requestedBy: auth.userId,
      stage: body.stage,
      idempotencyKey: body.idempotencyKey,
    });
    if (!job) throw new HttpError(409, "duplicate_request", "Esta solicitud ya fue registrada");

    await setWorkspaceStatus(access.id, "processing");
    res.status(202).json({ job });
  }),
);

jobsRouter.get(
  "/",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const limit = intQuery(req, "limit", 20, 1, 100);
    const { data, error } = await auth.db
      .from("jobs")
      .select("*")
      .eq("workspace_id", access.id)
      .order("created_at", { ascending: false })
      .limit(limit);
    raise(error, { status: 500, code: "job_list_failed", message: "No se pudieron leer las tareas" });
    res.json({ jobs: data ?? [] });
  }),
);

jobsRouter.get(
  "/:jobId",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const jobId = uuidParam(req, "jobId");
    const { data, error } = await auth.db
      .from("jobs")
      .select("*")
      .eq("id", jobId)
      .eq("workspace_id", access.id)
      .maybeSingle();
    raise(error, { status: 500, code: "job_query_failed", message: "No se pudo leer la tarea" });
    if (!data) throw new HttpError(404, "job_not_found", "Tarea no encontrada");
    res.json({ job: data });
  }),
);

jobsRouter.get(
  "/:jobId/events",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const jobId = uuidParam(req, "jobId");
    const after = intQuery(req, "after", 0, 0, Number.MAX_SAFE_INTEGER);
    const { data, error } = await auth.db
      .from("job_events")
      .select("id, job_id, agent, status, message, created_at")
      .eq("workspace_id", access.id)
      .eq("job_id", jobId)
      .gt("id", after)
      .order("id", { ascending: true })
      .limit(200);
    raise(error, { status: 500, code: "event_list_failed", message: "No se pudieron leer los eventos" });
    res.json({ events: data ?? [] });
  }),
);

jobsRouter.get(
  "/events/feed",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const after = intQuery(req, "after", 0, 0, Number.MAX_SAFE_INTEGER);
    const { data, error } = await auth.db
      .from("job_events")
      .select("id, job_id, agent, status, message, created_at")
      .eq("workspace_id", access.id)
      .gt("id", after)
      .order("id", { ascending: true })
      .limit(200);
    raise(error, { status: 500, code: "event_list_failed", message: "No se pudieron leer los eventos" });
    res.json({ events: data ?? [] });
  }),
);
