import { Router } from "express";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { HttpError } from "../../lib/http-error.js";
import { uuidParam } from "../../lib/params.js";
import { READ_URL_TTL_SECONDS } from "../../lib/constants.js";
import { getObjectBytes, signedDownloadUrl } from "../../integrations/storage/r2.js";
import { supabaseAdmin } from "../../db/supabase.js";
import type { DeliverableRow } from "../../types/db.js";

export const deliverablesRouter = Router({ mergeParams: true });

deliverablesRouter.use(requireAuth);

async function withUrl(row: DeliverableRow, includeTimeline = false) {
  const fileName = row.kind === "video" ? "memento.mp4" : row.kind === "collage" ? "collage.svg" : `${row.kind}.json`;
  let timelineData: unknown = null;
  let media: Array<{ id: string; kind: string; mimeType: string; originalName: string | null; url: string }> = [];
  if (includeTimeline && row.kind === "timeline" && row.status === "ready" && row.r2_key) {
    try {
      timelineData = JSON.parse((await getObjectBytes(row.r2_key)).toString("utf8"));
      const ids = [...new Set((timelineData as { moments?: Array<{ mediaIds?: string[] }> }).moments?.flatMap((moment) => moment.mediaIds ?? []) ?? [])];
      if (ids.length) {
        const assets = await supabaseAdmin
          .from("assets")
          .select("id, kind, mime_type, original_name, r2_key")
          .eq("workspace_id", row.workspace_id)
          .in("id", ids)
          .eq("status", "ready")
          .is("deleted_at", null)
          .not("r2_key", "is", null);
        if (assets.error) throw new Error("No se pudieron recuperar los recuerdos de la timeline");
        media = await Promise.all((assets.data ?? []).map(async (asset) => ({
          id: asset.id as string,
          kind: asset.kind as string,
          mimeType: asset.mime_type as string,
          originalName: asset.original_name as string | null,
          url: await signedDownloadUrl(asset.r2_key as string, READ_URL_TTL_SECONDS),
        })));
      }
    } catch {
      timelineData = null;
      media = [];
    }
  }
  return {
    ...row,
    url: row.status === "ready" && row.r2_key ? await signedDownloadUrl(row.r2_key, READ_URL_TTL_SECONDS) : null,
    downloadUrl: row.status === "ready" && row.r2_key ? await signedDownloadUrl(row.r2_key, READ_URL_TTL_SECONDS, fileName) : null,
    ...(includeTimeline && row.kind === "timeline" ? { timelineData, media } : {}),
  };
}

deliverablesRouter.get(
  "/",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const { data, error } = await auth.db
      .from("deliverables")
      .select("*")
      .eq("workspace_id", access.id)
      .order("created_at", { ascending: false });
    raise(error, { status: 500, code: "deliverable_list_failed", message: "No se pudieron leer los entregables" });
    res.json({ deliverables: await Promise.all(((data ?? []) as DeliverableRow[]).map((row) => withUrl(row))) });
  }),
);

deliverablesRouter.get(
  "/:deliverableId",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const deliverableId = uuidParam(req, "deliverableId");
    const { data, error } = await auth.db
      .from("deliverables")
      .select("*")
      .eq("id", deliverableId)
      .eq("workspace_id", access.id)
      .maybeSingle();
    raise(error, { status: 500, code: "deliverable_query_failed", message: "No se pudo leer el entregable" });
    if (!data) throw new HttpError(404, "deliverable_not_found", "Entregable no encontrado");
    res.json({ deliverable: await withUrl(data as DeliverableRow, true) });
  }),
);
