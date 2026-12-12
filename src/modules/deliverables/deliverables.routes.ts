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

interface ParsedTimeline {
  moments?: Array<{ mediaIds?: string[]; sources?: string[] }>;
  extraMediaIds?: string[];
  music?: { r2Key?: string | null } | null;
  voiceovers?: Array<{ momentId: string; r2Key: string }>;
}

async function withUrl(row: DeliverableRow, includeTimeline = false) {
  const fileName =
    row.kind === "video"
      ? "memento.mp4"
      : row.kind === "collage"
        ? "collage-editorial.svg"
        : row.kind === "cover"
          ? "portada-memento.svg"
          : `${row.kind}.json`;

  let timelineData: unknown = null;
  let media: Array<{
    id: string;
    kind: string;
    mimeType: string;
    originalName: string | null;
    contextNote: string | null;
    url: string;
  }> = [];
  let musicUrl: string | null = null;
  let voiceoverUrls: Record<string, string> = {};
  let relatedDeliverables: Record<string, { url: string | null; downloadUrl: string | null }> = {};

  if (includeTimeline && row.kind === "timeline" && row.status === "ready" && row.r2_key) {
    try {
      const parsed = JSON.parse((await getObjectBytes(row.r2_key)).toString("utf8")) as ParsedTimeline;
      timelineData = parsed;
      const ids = [
        ...new Set([
          ...(parsed.moments?.flatMap((moment) => [...(moment.mediaIds ?? []), ...(moment.sources ?? [])]) ?? []),
          ...(parsed.extraMediaIds ?? []),
        ]),
      ];

      if (ids.length) {
        const assets = await supabaseAdmin
          .from("assets")
          .select("id, kind, mime_type, original_name, context_note, r2_key")
          .eq("workspace_id", row.workspace_id)
          .in("id", ids)
          .eq("status", "ready")
          .is("deleted_at", null)
          .not("r2_key", "is", null);
        if (assets.error) throw new Error("No se pudieron recuperar los recuerdos de la timeline");
        media = await Promise.all(
          (assets.data ?? []).map(async (asset) => ({
            id: asset.id as string,
            kind: asset.kind as string,
            mimeType: asset.mime_type as string,
            originalName: asset.original_name as string | null,
            contextNote: asset.context_note as string | null,
            url: await signedDownloadUrl(asset.r2_key as string, READ_URL_TTL_SECONDS),
          })),
        );
      }

      if (parsed.music?.r2Key) {
        musicUrl = await signedDownloadUrl(parsed.music.r2Key, READ_URL_TTL_SECONDS).catch(() => null);
      }

      if (Array.isArray(parsed.voiceovers) && parsed.voiceovers.length > 0) {
        const entries = await Promise.all(
          parsed.voiceovers.map(async (vo) => {
            const url = await signedDownloadUrl(vo.r2Key, READ_URL_TTL_SECONDS).catch(() => null);
            return url ? ([vo.momentId, url] as const) : null;
          }),
        );
        voiceoverUrls = Object.fromEntries(entries.filter((item): item is readonly [string, string] => Boolean(item)));
      }

      // Sign latest cover, collage & video so the interactive web experience can display the full kit!
      const siblings = await supabaseAdmin
        .from("deliverables")
        .select("kind, version, r2_key, status")
        .eq("workspace_id", row.workspace_id)
        .in("kind", ["video", "collage", "cover"])
        .eq("status", "ready")
        .order("version", { ascending: false });

      const seenKinds = new Set<string>();
      for (const sib of (siblings.data ?? []) as Array<{ kind: string; r2_key: string | null }>) {
        if (seenKinds.has(sib.kind) || !sib.r2_key) continue;
        seenKinds.add(sib.kind);
        const dlName =
          sib.kind === "video" ? "memento.mp4" : sib.kind === "collage" ? "collage-editorial.svg" : "portada-memento.svg";
        relatedDeliverables[sib.kind] = {
          url: await signedDownloadUrl(sib.r2_key, READ_URL_TTL_SECONDS).catch(() => null),
          downloadUrl: await signedDownloadUrl(sib.r2_key, READ_URL_TTL_SECONDS, dlName).catch(() => null),
        };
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
    ...(includeTimeline && row.kind === "timeline"
      ? { timelineData, media, musicUrl, voiceoverUrls, relatedDeliverables }
      : {}),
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
