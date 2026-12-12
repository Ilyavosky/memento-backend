import { randomUUID } from "node:crypto";
import { Router } from "express";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { HttpError } from "../../lib/http-error.js";
import { uuidParam } from "../../lib/params.js";
import { ASSET_RULES, READ_URL_TTL_SECONDS, UPLOAD_URL_TTL_SECONDS } from "../../lib/constants.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { assetKey, deleteObjects, headObject, signedDownloadUrl, signedUploadUrl } from "../../integrations/storage/r2.js";
import type { AssetRow, WorkspaceSettings } from "../../types/db.js";
import { createNoteSchema, createUploadSchema, updateAssetSchema } from "./assets.schemas.js";
import { enqueueJob, hasActiveContentJobs } from "../../orchestrator/queue.js";
import { driveConnectionExists } from "../../integrations/drive/client.js";
import { generateJson } from "../../integrations/gemini/client.js";
import { env } from "../../config/env.js";
import { reverseGeocodeGeneralPlace } from "../../lib/geocoding.js";
import { z } from "zod";

const enhanceRequestSchema = z
  .object({
    imageBase64: z.string().min(100).max(450_000),
    mimeType: z.enum(["image/jpeg", "image/webp", "image/png"]).default("image/jpeg"),
  })
  .strict();

const enhanceResponseSchema = z.object({
  brightness: z.number().min(-25).max(35),
  contrast: z.number().min(-15).max(30),
  saturation: z.number().min(-15).max(28),
  warmth: z.number().min(-20).max(22),
  shadows: z.number().min(0).max(45),
  note: z.string().min(4).max(95),
});

export const assetsRouter = Router({ mergeParams: true });

assetsRouter.use(requireAuth);

async function ensureCapacity(workspaceId: string): Promise<void> {
  const [workspace, count] = await Promise.all([
    supabaseAdmin.from("workspaces").select("max_assets").eq("id", workspaceId).single(),
    supabaseAdmin
      .from("assets")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .is("deleted_at", null),
  ]);
  raise(workspace.error, { status: 500, code: "asset_limit_check_failed", message: "No se pudo verificar el limite" });
  raise(count.error, { status: 500, code: "asset_limit_check_failed", message: "No se pudo verificar el limite" });
  if ((count.count ?? 0) >= (workspace.data?.max_assets as number)) {
    throw new HttpError(409, "asset_limit_reached", "El espacio alcanzo el maximo de archivos");
  }
}

async function assertContributionAllowed(
  workspaceId: string,
  userId: string,
  kind: "photo" | "video" | "audio" | "note",
  includesText = false,
): Promise<void> {
  const { data, error } = await supabaseAdmin.from("workspaces").select("settings, status").eq("id", workspaceId).single();
  raise(error, { status: 500, code: "workspace_query_failed", message: "No se pudo leer el espacio" });
  if (data?.status !== "collecting") {
    throw new HttpError(409, "contributions_closed", "Este espacio no está recibiendo aportes");
  }
  if (await hasActiveContentJobs(workspaceId)) {
    throw new HttpError(409, "pipeline_busy", "Los aportes están pausados mientras se procesa la historia");
  }
  const settings = (data?.settings ?? {}) as WorkspaceSettings;
  if (settings.mode !== "live") return;

  if (includesText) {
    throw new HttpError(403, "live_event_no_text", "En un evento en vivo no se pueden adjuntar notas de texto");
  }
  if (kind !== "photo") {
    throw new HttpError(403, "live_event_photo_only", "En este evento solo se pueden aportar fotos");
  }
  const now = Date.now();
  if (settings.eventStartsAt && now < Date.parse(settings.eventStartsAt)) {
    throw new HttpError(409, "event_not_open", "El evento todavía no está abierto para aportes");
  }
  if (settings.eventEndsAt && now > Date.parse(settings.eventEndsAt)) {
    throw new HttpError(409, "event_closed", "La ventana de aportes de este evento terminó");
  }

  const { count, error: countError } = await supabaseAdmin
    .from("assets")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .eq("uploaded_by", userId)
    .eq("kind", "photo")
    .is("deleted_at", null);
  raise(countError, { status: 500, code: "member_asset_limit_check_failed", message: "No se pudo verificar el límite de aportes" });
  const limit = settings.maxPhotosPerMember ?? 5;
  if ((count ?? 0) >= limit) {
    throw new HttpError(409, "member_asset_limit_reached", `Puedes aportar hasta ${limit} fotos a este evento`);
  }
}

async function loadAsset(workspaceId: string, assetId: string): Promise<AssetRow> {
  const { data, error } = await supabaseAdmin
    .from("assets")
    .select("*")
    .eq("id", assetId)
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .maybeSingle();
  raise(error, { status: 500, code: "asset_query_failed", message: "No se pudo leer el archivo" });
  if (!data) throw new HttpError(404, "asset_not_found", "Archivo no encontrado");
  return data as AssetRow;
}

async function saveAssetLocation(workspaceId: string, assetId: string, location: string | null): Promise<void> {
  const { data, error } = await supabaseAdmin.from("workspaces").select("settings").eq("id", workspaceId).single();
  if (error || !data) return;
  const settings = (data.settings ?? {}) as WorkspaceSettings;
  const nextLocations = { ...(settings.assetLocations ?? {}) };
  if (location && location.trim()) {
    nextLocations[assetId] = location.trim().slice(0, 120);
  } else {
    delete nextLocations[assetId];
  }
  await supabaseAdmin
    .from("workspaces")
    .update({ settings: { ...settings, assetLocations: nextLocations } })
    .eq("id", workspaceId);
}

assetsRouter.post(
  "/enhance-hint",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const body = enhanceRequestSchema.parse(req.body ?? {});
    if (!env.GEMINI_API_KEY) {
      res.json({ ai: false, adjustments: null });
      return;
    }

    try {
      const result = await generateJson({
        system:
          "You are a subtle portrait & event photo colorist. Inspect the photo and return gentle, natural lighting/tone adjustments (never over-processed or artificial). Keep faces natural. Reply strictly as JSON with Spanish 'note' (max 85 chars) describing what you improved.",
        parts: [
          {
            text: 'Return JSON: {"brightness": -25..35, "contrast": -15..30, "saturation": -15..28, "warmth": -20..22, "shadows": 0..45, "note": "breve resumen en español"}',
          },
          { inlineData: { mimeType: body.mimeType, data: body.imageBase64 } },
        ],
        schema: enhanceResponseSchema,
        temperature: 0.2,
      });
      res.json({ ai: true, adjustments: result.data });
    } catch {
      res.json({ ai: false, adjustments: null });
    }
  }),
);

assetsRouter.post(
  "/uploads",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const body = createUploadSchema.parse(req.body);
    await assertContributionAllowed(access.id, auth.userId, body.kind, Boolean(body.contextNote));
    await ensureCapacity(access.id);

    const workspaceMeta = await supabaseAdmin.from("workspaces").select("settings").eq("id", access.id).single();
    const workspaceSettings = (workspaceMeta.data?.settings ?? {}) as WorkspaceSettings;
    const isLive = workspaceSettings.mode === "live";
    const resolvedCapturedAt = body.capturedAt ?? (isLive ? new Date().toISOString() : null);

    let resolvedLocation: string | null = body.location?.trim() || null;
    if (!resolvedLocation && body.latitude !== undefined && body.longitude !== undefined) {
      resolvedLocation = await reverseGeocodeGeneralPlace(body.latitude, body.longitude);
    }

    const assetId = randomUUID();
    const extension = ASSET_RULES[body.kind].mimes[body.mimeType] as string;
    const key = assetKey(access.id, assetId, extension);

    const { data, error } = await supabaseAdmin
      .from("assets")
      .insert({
        id: assetId,
        workspace_id: access.id,
        uploaded_by: auth.userId,
        kind: body.kind,
        mime_type: body.mimeType,
        original_name: body.originalName ?? null,
        size_bytes: body.sizeBytes,
        r2_key: key,
        status: "pending",
        captured_at: resolvedCapturedAt,
        context_note: body.contextNote ?? null,
      })
      .select("*")
      .single();
    raise(error, { status: 500, code: "asset_create_failed", message: "No se pudo registrar el archivo" });

    if (resolvedLocation) {
      await saveAssetLocation(access.id, assetId, resolvedLocation);
    }

    const url = await signedUploadUrl(key, body.mimeType, UPLOAD_URL_TTL_SECONDS);
    res.status(201).json({
      asset: {
        ...data,
        location: workspaceSettings.showLocations ? resolvedLocation : null,
      },
      upload: {
        method: "PUT",
        url,
        headers: { "Content-Type": body.mimeType },
        expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
      },
    });
  }),
);

assetsRouter.post(
  "/:assetId/confirm",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const assetId = uuidParam(req, "assetId");
    const asset = await loadAsset(access.id, assetId);

    if (asset.uploaded_by !== auth.userId && access.role !== "owner" && access.role !== "editor") {
      throw new HttpError(403, "forbidden", "No tienes permiso para esta accion");
    }
    if (asset.status !== "pending" || !asset.r2_key) {
      throw new HttpError(409, "already_confirmed", "El archivo ya fue confirmado");
    }

    const object = await headObject(asset.r2_key);
    if (!object || object.size <= 0) {
      throw new HttpError(400, "upload_missing", "El archivo no se subio correctamente");
    }
    const rule = ASSET_RULES[asset.kind as Exclude<AssetRow["kind"], "note">];
    if (object.size > rule.maxBytes) {
      await deleteObjects([asset.r2_key]).catch(() => undefined);
      await supabaseAdmin
        .from("assets")
        .update({ status: "failed", failure_reason: "size_exceeded", deleted_at: new Date().toISOString() })
        .eq("id", asset.id);
      throw new HttpError(400, "file_too_large", "El archivo supera el tamano maximo");
    }

    const { data, error } = await supabaseAdmin
      .from("assets")
      .update({ status: "uploaded", size_bytes: object.size })
      .eq("id", asset.id)
      .select("*")
      .single();
    raise(error, { status: 500, code: "asset_confirm_failed", message: "No se pudo confirmar el archivo" });
    if (await driveConnectionExists(access.id)) {
      await supabaseAdmin
        .from("assets")
        .update({ drive_backup_status: "pending", drive_backup_error: null })
        .eq("workspace_id", access.id)
        .eq("id", asset.id);
      try {
        await enqueueJob({
          workspaceId: access.id,
          requestedBy: auth.userId,
          stage: "drive_backup",
          payload: { assetId: asset.id },
          idempotencyKey: `asset-drive:${asset.id}`,
        });
      } catch (backupError) {
        const message = backupError instanceof Error ? backupError.message : "No se pudo programar el respaldo de Drive";
        await supabaseAdmin.from("assets").update({ drive_backup_status: "failed", drive_backup_error: message.slice(0, 500) }).eq("id", asset.id);
      }
    }
    res.json({ asset: data });
  }),
);

assetsRouter.post(
  "/notes",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const body = createNoteSchema.parse(req.body);
    await assertContributionAllowed(access.id, auth.userId, "note");
    await ensureCapacity(access.id);

    const { data, error } = await supabaseAdmin
      .from("assets")
      .insert({
        workspace_id: access.id,
        uploaded_by: auth.userId,
        kind: "note",
        mime_type: "text/plain",
        size_bytes: Buffer.byteLength(body.text, "utf8"),
        status: "uploaded",
        context_note: body.text,
        captured_at: body.capturedAt ?? null,
      })
      .select("*")
      .single();
    raise(error, { status: 500, code: "note_create_failed", message: "No se pudo guardar la nota" });
    if (await driveConnectionExists(access.id)) {
      await supabaseAdmin
        .from("assets")
        .update({ drive_backup_status: "pending", drive_backup_error: null })
        .eq("workspace_id", access.id)
        .eq("id", data.id);
      try {
        await enqueueJob({
          workspaceId: access.id,
          requestedBy: auth.userId,
          stage: "drive_backup",
          payload: { assetId: data.id },
          idempotencyKey: `asset-drive:${data.id}`,
        });
      } catch (backupError) {
        const message = backupError instanceof Error ? backupError.message : "No se pudo programar el respaldo de Drive";
        await supabaseAdmin.from("assets").update({ drive_backup_status: "failed", drive_backup_error: message.slice(0, 500) }).eq("id", data.id);
      }
    }
    res.status(201).json({ asset: data });
  }),
);

assetsRouter.get(
  "/",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const [assetsResult, workspaceMeta] = await Promise.all([
      auth.db.from("assets").select("*").eq("workspace_id", access.id).order("created_at", { ascending: true }),
      supabaseAdmin.from("workspaces").select("settings").eq("id", access.id).maybeSingle(),
    ]);
    const { data, error } = assetsResult;
    const workspaceSettings = (workspaceMeta.data?.settings ?? {}) as WorkspaceSettings;
    const assetLocations = workspaceSettings.showLocations ? (workspaceSettings.assetLocations ?? {}) : {};
    const memberVisibleData = (access.role === "contributor"
      ? (data ?? []).filter((asset) => asset.uploaded_by === auth.userId)
      : (data ?? [])) as AssetRow[];
    raise(error, { status: 500, code: "asset_list_failed", message: "No se pudieron leer los archivos" });

    const uploaderIds = [...new Set(memberVisibleData.map((asset) => asset.uploaded_by).filter(Boolean))];
    const authorById = new Map<string, string>();
    if (uploaderIds.length > 0) {
      const profilesRes = await supabaseAdmin
        .from("profiles")
        .select("user_id, display_name")
        .in("user_id", uploaderIds);
      for (const row of (profilesRes.data ?? []) as Array<{ user_id: string; display_name: string | null }>) {
        if (row.display_name?.trim()) authorById.set(row.user_id, row.display_name.trim());
      }
    }

    const assets = await Promise.all(
      memberVisibleData.map(async (asset) => ({
        ...asset,
        authorName: authorById.get(asset.uploaded_by) ?? null,
        location: assetLocations[asset.id] ?? null,
        url:
          asset.r2_key && asset.status !== "pending"
            ? await signedDownloadUrl(asset.r2_key, READ_URL_TTL_SECONDS)
            : null,
      })),
    );
    res.json({ assets });
  }),
);

assetsRouter.patch(
  "/:assetId",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const assetId = uuidParam(req, "assetId");
    const body = updateAssetSchema.parse(req.body);
    if (body.contextNote) {
      const workspace = await supabaseAdmin.from("workspaces").select("settings").eq("id", access.id).single();
      raise(workspace.error, { status: 500, code: "workspace_query_failed", message: "No se pudo leer el espacio" });
      if ((workspace.data?.settings as WorkspaceSettings | null)?.mode === "live") {
        throw new HttpError(403, "live_event_no_text", "En un evento en vivo no se pueden agregar notas de texto");
      }
    }
    const patch: Record<string, unknown> = {};
    if (body.contextNote !== undefined) patch.context_note = body.contextNote;
    if (body.capturedAt !== undefined) patch.captured_at = body.capturedAt;
    if (Object.keys(patch).length === 0 && body.location === undefined) {
      throw new HttpError(400, "empty_update", "No hay cambios que aplicar");
    }

    let updatedRow: AssetRow | null = null;
    if (Object.keys(patch).length > 0) {
      const { data, error } = await auth.db
        .from("assets")
        .update(patch)
        .eq("id", assetId)
        .eq("workspace_id", access.id)
        .select("*")
        .maybeSingle();
      raise(error, { status: 500, code: "asset_update_failed", message: "No se pudo actualizar el archivo" });
      if (!data) throw new HttpError(404, "asset_not_found", "Archivo no encontrado");
      updatedRow = data as AssetRow;
    } else {
      const existing = await loadAsset(access.id, assetId);
      if (existing.uploaded_by !== auth.userId && access.role !== "owner" && access.role !== "editor") {
        throw new HttpError(403, "forbidden", "No tienes permiso para esta accion");
      }
      updatedRow = existing;
    }

    if (body.location !== undefined) {
      await saveAssetLocation(access.id, assetId, body.location);
    }
    res.json({ asset: { ...updatedRow, ...(body.location !== undefined ? { location: body.location || null } : {}) } });
  }),
);

assetsRouter.delete(
  "/:assetId",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const assetId = uuidParam(req, "assetId");
    const asset = await loadAsset(access.id, assetId);

    if (asset.uploaded_by !== auth.userId && access.role !== "owner" && access.role !== "editor") {
      throw new HttpError(403, "forbidden", "No tienes permiso para esta accion");
    }

    // The new tombstone fails the user's SELECT policy (deleted_at IS NULL),
    // including when UPDATE has no RETURNING. Authorize above, then write on
    // the server so deleted assets remain hidden by RLS.
    const { data, error } = await supabaseAdmin
      .from("assets")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", asset.id)
      .eq("workspace_id", access.id)
      .is("deleted_at", null)
      .select("id")
      .maybeSingle();
    raise(error, { status: 500, code: "asset_delete_failed", message: "No se pudo eliminar el archivo" });
    if (!data) throw new HttpError(404, "asset_not_found", "Archivo no encontrado");
    res.status(204).end();
  }),
);
