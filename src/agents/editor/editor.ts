import type { ObjectId } from "mongodb";
import { env } from "../../config/env.js";
import { DEFAULT_MAX_DURATION_SECONDS, RENDER_SOURCE_URL_TTL_SECONDS } from "../../lib/constants.js";
import { sleep } from "../../lib/pool.js";
import { renderManifests } from "../../db/repositories.js";
import type { PlanDesign, PlanMoment, RenderManifestDoc, StoryPlanDoc } from "../../db/mongo-types.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { getRender, submitRender, type ShotstackStatus } from "../../integrations/shotstack/client.js";
import { buildEdit, type RenderSource } from "../../integrations/shotstack/edit.js";
import { signedDownloadUrl } from "../../integrations/storage/r2.js";
import type { JobContext } from "../../orchestrator/context.js";
import { setProgress } from "../../orchestrator/queue.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { AssetRow } from "../../types/db.js";

export const EDITOR_PROMPT_VERSION = "editor-shotstack-v2";

const CLOSING_TEXT = "Hecho con Memento";

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_POLL_ERRORS = 5;

const STATUS_PROGRESS: Record<ShotstackStatus, number> = {
  queued: 10,
  fetching: 25,
  rendering: 60,
  saving: 90,
  done: 100,
  failed: 0,
};

async function loadSources(workspaceId: string, moments: PlanMoment[]): Promise<Map<string, AssetRow>> {
  const ids = [...new Set(moments.flatMap((moment) => moment.mediaIds))];
  const { data, error } = await supabaseAdmin
    .from("assets")
    .select("*")
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .in("id", ids);
  if (error) throw new Error(`No se pudieron leer los medios: ${error.message}`);
  return new Map(((data ?? []) as AssetRow[]).map((asset) => [asset.id, asset]));
}

async function resolveMusic(): Promise<{ stored: string; submitted: string } | null> {
  if (env.MUSIC_URL) return { stored: env.MUSIC_URL, submitted: env.MUSIC_URL };
  if (env.MUSIC_R2_KEY) {
    return {
      stored: `r2://${env.MUSIC_R2_KEY}`,
      submitted: await signedDownloadUrl(env.MUSIC_R2_KEY, RENDER_SOURCE_URL_TTL_SECONDS),
    };
  }
  return null;
}

export async function runEditor(
  ctx: JobContext,
  plan: StoryPlanDoc,
): Promise<{ manifestVersion: number; url: string; totalSeconds: number }> {
  return runAgent(
    ctx,
    {
      agent: "editor",
      model: { provider: "shotstack", name: env.SHOTSTACK_ENV },
      promptVersion: EDITOR_PROMPT_VERSION,
      startMessage: "Montando el video",
    },
    async () => {
      const assets = await loadSources(ctx.workspace.id, plan.moments);
      const sourceFor = (mediaId: string): AssetRow => {
        const asset = assets.get(mediaId);
        if (!asset || !asset.r2_key) throw new Error(`El medio ${mediaId} ya no esta disponible`);
        if (asset.kind !== "photo" && asset.kind !== "video") throw new Error(`El medio ${mediaId} no es visual`);
        return asset;
      };

      const keyResolver = (mediaId: string): RenderSource => {
        const asset = sourceFor(mediaId);
        return { kind: asset.kind as "photo" | "video", src: `r2://${asset.r2_key}` };
      };
      const music = await resolveMusic();
      const baseOptions = { title: plan.title, closingText: CLOSING_TEXT, resolution: env.SHOTSTACK_RESOLUTION };
      const stored = buildEdit(plan.moments, plan.design as PlanDesign, keyResolver, {
        ...baseOptions,
        musicSrc: music?.stored,
      });

      const urls = new Map<string, string>();
      for (const mediaId of assets.keys()) {
        const asset = sourceFor(mediaId);
        urls.set(mediaId, await signedDownloadUrl(asset.r2_key as string, RENDER_SOURCE_URL_TTL_SECONDS));
      }
      const submitted = buildEdit(
        plan.moments,
        plan.design as PlanDesign,
        (mediaId) => {
          const asset = sourceFor(mediaId);
          return { kind: asset.kind as "photo" | "video", src: urls.get(mediaId) as string };
        },
        { ...baseOptions, musicSrc: music?.submitted },
      );

      const now = new Date();
      const maxDuration = ctx.workspace.settings.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS;
      const version = await renderManifests.nextVersion(ctx.workspace.id);
      const manifest: RenderManifestDoc = {
        workspaceId: ctx.workspace.id,
        jobId: ctx.job.id,
        planVersion: plan.version,
        version,
        provider: "shotstack",
        timeline: stored.edit.timeline as unknown as Record<string, unknown>,
        output: {
          format: "mp4",
          orientation: plan.design.orientation,
          resolution: env.SHOTSTACK_RESOLUTION,
          maxDurationSeconds: maxDuration,
        },
        render: { status: "queued", providerRenderId: null, progress: 0, url: null, error: null, finishedAt: null },
        createdAt: now,
        updatedAt: now,
      };
      const manifestId: ObjectId = await renderManifests.insert(manifest);

      try {
        const renderId = await submitRender(submitted.edit);
        await renderManifests.setRender(manifestId, { providerRenderId: renderId, status: "rendering" });

        const deadline = Date.now() + POLL_TIMEOUT_MS;
        let errors = 0;
        let lastProgress = -1;
        while (Date.now() < deadline) {
          await sleep(POLL_INTERVAL_MS);
          let state;
          try {
            state = await getRender(renderId);
            errors = 0;
          } catch (err) {
            errors += 1;
            if (errors >= MAX_POLL_ERRORS) throw err;
            continue;
          }

          const progress = STATUS_PROGRESS[state.status];
          if (progress !== lastProgress && state.status !== "failed") {
            lastProgress = progress;
            await setProgress(ctx.job.id, progress);
            await renderManifests.setRender(manifestId, { progress });
          }

          if (state.status === "failed") throw new Error(`Shotstack fallo el render: ${state.error ?? "sin detalle"}`);
          if (state.status === "done") {
            if (!state.url) throw new Error("Shotstack termino sin URL de salida");
            await renderManifests.setRender(manifestId, {
              status: "done",
              progress: 100,
              url: state.url,
              finishedAt: new Date(),
            });
            return {
              value: { manifestVersion: version, url: state.url, totalSeconds: submitted.totalSeconds },
              inputRefs: [...assets.keys()],
              output: { manifestVersion: version, totalSeconds: submitted.totalSeconds, renderId },
              doneMessage: `Video renderizado (${Math.round(submitted.totalSeconds)} s)`,
            };
          }
        }
        throw new Error("El render tardo demasiado");
      } catch (err) {
        await renderManifests
          .setRender(manifestId, {
            status: "failed",
            error: (err instanceof Error ? err.message : String(err)).slice(0, 2000),
            finishedAt: new Date(),
          })
          .catch((updateError) => console.error("manifest update failed", updateError));
        throw err;
      }
    },
  );
}
