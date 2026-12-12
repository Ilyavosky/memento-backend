import { randomBytes, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { HttpError } from "../../lib/http-error.js";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import type { DeliverableRow, WorkspaceRow, WorkspaceSettings } from "../../types/db.js";
import { buildDeliverableWithUrl } from "../deliverables/deliverable-payload.js";

export const workspaceShareRouter = Router({ mergeParams: true });
export const publicStoriesRouter = Router();

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;

const enableShareSchema = z
  .object({
    regenerate: z.boolean().optional(),
  })
  .strict();

function buildShareUrl(token: string): string {
  return `${env.APP_URL.replace(/\/+$/, "")}/s/${token}`;
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

workspaceShareRouter.use(requireAuth);

workspaceShareRouter.get(
  "/",
  requireRole(),
  handle(async (req, res) => {
    const access = req.workspace!;
    const { data, error } = await supabaseAdmin
      .from("workspaces")
      .select("settings")
      .eq("id", access.id)
      .maybeSingle();
    raise(error, { status: 500, code: "share_query_failed", message: "No se pudo consultar el estado para compartir" });
    const settings = (data?.settings ?? {}) as WorkspaceSettings;
    const enabled = Boolean(settings.publicShareEnabled && settings.publicShareToken);
    res.json({
      enabled,
      shareUrl: enabled && settings.publicShareToken ? buildShareUrl(settings.publicShareToken) : null,
    });
  }),
);

workspaceShareRouter.post(
  "/",
  requireRole("owner"),
  handle(async (req, res) => {
    const access = req.workspace!;
    const body = enableShareSchema.parse(req.body ?? {});

    const timelineCheck = await supabaseAdmin
      .from("deliverables")
      .select("id")
      .eq("workspace_id", access.id)
      .eq("kind", "timeline")
      .eq("status", "ready")
      .limit(1);
    raise(timelineCheck.error, { status: 500, code: "share_check_failed", message: "No se pudo verificar la historia generada" });
    if ((timelineCheck.data?.length ?? 0) === 0) {
      throw new HttpError(409, "story_not_ready", "Primero genera la historia final antes de compartirla públicamente");
    }

    const existing = await supabaseAdmin
      .from("workspaces")
      .select("settings")
      .eq("id", access.id)
      .maybeSingle();
    raise(existing.error, { status: 500, code: "share_query_failed", message: "No se pudo leer la configuración del espacio" });
    if (!existing.data) throw new HttpError(404, "workspace_not_found", "Espacio no encontrado");

    const currentSettings = (existing.data.settings ?? {}) as WorkspaceSettings;
    const token =
      !body.regenerate && currentSettings.publicShareToken && TOKEN_PATTERN.test(currentSettings.publicShareToken)
        ? currentSettings.publicShareToken
        : randomBytes(24).toString("base64url");

    const nextSettings: WorkspaceSettings = {
      ...currentSettings,
      publicShareEnabled: true,
      publicShareToken: token,
    };

    const updated = await supabaseAdmin
      .from("workspaces")
      .update({ settings: nextSettings })
      .eq("id", access.id);
    raise(updated.error, { status: 500, code: "share_enable_failed", message: "No se pudo activar el enlace público" });

    res.json({
      enabled: true,
      shareUrl: buildShareUrl(token),
    });
  }),
);

workspaceShareRouter.delete(
  "/",
  requireRole("owner"),
  handle(async (req, res) => {
    const access = req.workspace!;
    const existing = await supabaseAdmin
      .from("workspaces")
      .select("settings")
      .eq("id", access.id)
      .maybeSingle();
    raise(existing.error, { status: 500, code: "share_query_failed", message: "No se pudo leer la configuración del espacio" });
    if (!existing.data) throw new HttpError(404, "workspace_not_found", "Espacio no encontrado");

    const currentSettings = (existing.data.settings ?? {}) as WorkspaceSettings;
    const nextSettings: WorkspaceSettings = {
      ...currentSettings,
      publicShareEnabled: false,
      publicShareToken: null,
    };

    const updated = await supabaseAdmin
      .from("workspaces")
      .update({ settings: nextSettings })
      .eq("id", access.id);
    raise(updated.error, { status: 500, code: "share_disable_failed", message: "No se pudo desactivar el enlace público" });

    res.json({ enabled: false, shareUrl: null });
  }),
);

publicStoriesRouter.get(
  "/:token",
  handle(async (req, res) => {
    const token = String(req.params.token ?? "").trim();
    if (!TOKEN_PATTERN.test(token)) {
      throw new HttpError(404, "public_story_not_found", "Esta historia compartida no existe o fue desactivada");
    }

    const { data, error } = await supabaseAdmin
      .from("workspaces")
      .select("id, name, description, tone, status, settings")
      .filter("settings->>publicShareToken", "eq", token)
      .maybeSingle();
    raise(error, { status: 500, code: "public_story_query_failed", message: "No se pudo abrir esta historia" });

    const workspace = data as Pick<WorkspaceRow, "id" | "name" | "description" | "tone" | "status" | "settings"> | null;
    const storedToken = workspace?.settings?.publicShareToken;
    if (!workspace || !workspace.settings?.publicShareEnabled || !storedToken || !safeTokenEquals(storedToken, token)) {
      throw new HttpError(404, "public_story_not_found", "Esta historia compartida no existe o fue desactivada");
    }

    const timelineRes = await supabaseAdmin
      .from("deliverables")
      .select("*")
      .eq("workspace_id", workspace.id)
      .eq("kind", "timeline")
      .eq("status", "ready")
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    raise(timelineRes.error, { status: 500, code: "public_story_deliverable_failed", message: "No se pudo cargar la historia" });
    if (!timelineRes.data) {
      throw new HttpError(404, "public_story_not_ready", "Esta historia todavía no está disponible");
    }

    const hydrated = await buildDeliverableWithUrl(timelineRes.data as DeliverableRow, true);
    const { r2_key: _r2Key, drive_file_id: _driveFileId, ...publicDeliverable } = hydrated;

    res.setHeader("Cache-Control", "no-store");
    res.json({
      workspace: {
        id: workspace.id,
        name: workspace.name,
        description: workspace.description,
        tone: workspace.tone,
        status: workspace.status,
      },
      deliverable: publicDeliverable,
    });
  }),
);
