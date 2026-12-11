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
import type { AssetRow } from "../../types/db.js";
import { createNoteSchema, createUploadSchema, updateAssetSchema } from "./assets.schemas.js";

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

assetsRouter.post(
  "/uploads",
  requireRole("owner", "editor", "contributor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const body = createUploadSchema.parse(req.body);
    await ensureCapacity(access.id);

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
        captured_at: body.capturedAt ?? null,
        context_note: body.contextNote ?? null,
      })
      .select("*")
      .single();
    raise(error, { status: 500, code: "asset_create_failed", message: "No se pudo registrar el archivo" });

    const url = await signedUploadUrl(key, body.mimeType, UPLOAD_URL_TTL_SECONDS);
    res.status(201).json({
      asset: data,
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
    res.status(201).json({ asset: data });
  }),
);

assetsRouter.get(
  "/",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const { data, error } = await auth.db
      .from("assets")
      .select("*")
      .eq("workspace_id", access.id)
      .order("created_at", { ascending: true });
    raise(error, { status: 500, code: "asset_list_failed", message: "No se pudieron leer los archivos" });

    const assets = await Promise.all(
      ((data ?? []) as AssetRow[]).map(async (asset) => ({
        ...asset,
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
    const patch: Record<string, unknown> = {};
    if (body.contextNote !== undefined) patch.context_note = body.contextNote;
    if (body.capturedAt !== undefined) patch.captured_at = body.capturedAt;
    if (Object.keys(patch).length === 0) throw new HttpError(400, "empty_update", "No hay cambios que aplicar");

    const { data, error } = await auth.db
      .from("assets")
      .update(patch)
      .eq("id", assetId)
      .eq("workspace_id", access.id)
      .select("*")
      .maybeSingle();
    raise(error, { status: 500, code: "asset_update_failed", message: "No se pudo actualizar el archivo" });
    if (!data) throw new HttpError(404, "asset_not_found", "Archivo no encontrado");
    res.json({ asset: data });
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

    const { error } = await auth.db
      .from("assets")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", asset.id)
      .eq("workspace_id", access.id);
    raise(error, { status: 500, code: "asset_delete_failed", message: "No se pudo eliminar el archivo" });

    if (asset.r2_key) {
      await deleteObjects([asset.r2_key]).catch((err) => console.error("r2 cleanup failed", err));
      await supabaseAdmin.from("assets").update({ r2_key: null }).eq("id", asset.id);
    }
    res.status(204).end();
  }),
);
