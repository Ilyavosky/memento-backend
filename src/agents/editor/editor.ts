import type { ObjectId } from "mongodb";
import { env } from "../../config/env.js";
import { DEFAULT_MAX_DURATION_SECONDS, RENDER_SOURCE_URL_TTL_SECONDS } from "../../lib/constants.js";
import { readImageDimensions } from "../../lib/image-dimensions.js";
import { mapPool, sleep } from "../../lib/pool.js";
import { mediaAnalysis, renderManifests } from "../../db/repositories.js";
import { renderablePlan, type PlanDesign, type PlanMoment, type RenderManifestDoc, type StoryPlanDoc } from "../../db/mongo-types.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { getRender, submitRender, type ShotstackStatus } from "../../integrations/shotstack/client.js";
import { buildEdit, type MusicInput, type RenderSource } from "../../integrations/shotstack/edit.js";
import { getObjectHead, signedDownloadUrl } from "../../integrations/storage/r2.js";
import { ensureMusic } from "../composer/composer.js";
import type { JobContext } from "../../orchestrator/context.js";
import { emitEvent, setProgress } from "../../orchestrator/queue.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { AssetRow } from "../../types/db.js";

export const EDITOR_PROMPT_VERSION = "editor-shotstack-v4";

const CLOSING_TEXT = "Hecho con Memento";

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_POLL_ERRORS = 5;

const STATUS_PROGRESS: Record<ShotstackStatus, number> = {
  queued: 5,
  fetching: 18,
  preprocessing: 32,
  generating: 48,
  rendering: 68,
  saving: 92,
  done: 100,
  failed: 0,
};

const STATUS_MESSAGE: Record<ShotstackStatus, string> = {
  queued: "Video en la cola del editor",
  fetching: "El editor está preparando las fotos y videos",
  preprocessing: "El editor está adaptando los medios al formato del video",
  generating: "El editor está procesando recursos del montaje",
  rendering: "El editor está armando las escenas y transiciones",
  saving: "El video está terminado; guardando el archivo",
  done: "El video terminó de renderizarse",
  failed: "El editor no pudo terminar el video",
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

interface ResolvedMusic {
  stored: MusicInput;
  submitted: MusicInput;
}

async function resolveMusic(ctx: JobContext, plan: StoryPlanDoc): Promise<ResolvedMusic | null> {
  if (ctx.workspace.settings.music === "off") return null;
  if (env.MUSIC_URL) {
    const input = { src: env.MUSIC_URL, volume: env.MUSIC_VOLUME };
    return { stored: input, submitted: input };
  }
  if (env.MUSIC_R2_KEY) {
    return {
      stored: { src: `r2://${env.MUSIC_R2_KEY}`, volume: env.MUSIC_VOLUME },
      submitted: { src: await signedDownloadUrl(env.MUSIC_R2_KEY, RENDER_SOURCE_URL_TTL_SECONDS), volume: env.MUSIC_VOLUME },
    };
  }
  const music = await ensureMusic(ctx, plan, { hasClosing: true });
  if (!music?.r2Key) {
    throw new Error(
      "No se pudo preparar la banda sonora. Revisa la cuota de Lyria o configura STABILITY_API_KEY, MUSIC_R2_KEY o MUSIC_URL. Desactiva música solo si quieres un video sin audio.",
    );
  }
  const meta = { volume: env.MUSIC_VOLUME, ...(music.durationSeconds ? { durationSeconds: music.durationSeconds } : {}) };
  return {
    stored: { src: `r2://${music.r2Key}`, ...meta },
    submitted: { src: await signedDownloadUrl(music.r2Key, RENDER_SOURCE_URL_TTL_SECONDS), ...meta },
  };
}

async function measurePhotos(assets: Map<string, AssetRow>): Promise<Map<string, number>> {
  const photos = [...assets.values()].filter((asset) => asset.kind === "photo" && asset.r2_key);
  const aspects = new Map<string, number>();
  await mapPool(photos, 4, async (asset) => {
    try {
      const head = await getObjectHead(asset.r2_key as string, 512 * 1024);
      const size = readImageDimensions(head);
      if (size) aspects.set(asset.id, size.width / size.height);
    } catch (err) {
      console.error("no se pudo medir la foto", asset.id, err);
    }
  });
  return aspects;
}

export async function runEditor(
  ctx: JobContext,
  plan: StoryPlanDoc,
): Promise<{ manifestVersion: number; url: string; totalSeconds: number }> {
  plan = renderablePlan(plan);
  if (plan.moments.length === 0) throw new Error("Incluye al menos un capítulo antes de generar el video");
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

      const analyses = await mediaAnalysis.latestForMedia(ctx.workspace.id, [...assets.keys()]);
      const focusById = new Map(analyses.filter((analysis) => analysis.focus).map((analysis) => [analysis.mediaId, analysis.focus]));
      const aspects = await measurePhotos(assets);
      const describe = (mediaId: string): Pick<RenderSource, "aspect" | "focus"> => ({
        aspect: aspects.get(mediaId),
        focus: focusById.get(mediaId),
      });

      const keyResolver = (mediaId: string): RenderSource => {
        const asset = sourceFor(mediaId);
        return { kind: asset.kind as "photo" | "video", src: `r2://${asset.r2_key}`, ...describe(mediaId) };
      };
      const music = await resolveMusic(ctx, plan);
      const baseOptions = {
        title: plan.title,
        closingText: CLOSING_TEXT,
        resolution: env.SHOTSTACK_RESOLUTION,
        stackLayout: env.LAYOUT_STACK,
        tone: plan.tone,
      };
      const stored = buildEdit(plan.moments, plan.design as PlanDesign, keyResolver, {
        ...baseOptions,
        music: music?.stored,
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
          return { kind: asset.kind as "photo" | "video", src: urls.get(mediaId) as string, ...describe(mediaId) };
        },
        { ...baseOptions, music: music?.submitted },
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
        let lastStatus: ShotstackStatus | null = null;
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
          if (progress === undefined) throw new Error(`Shotstack devolvió un estado desconocido: ${String(state.status)}`);
          if (state.status !== lastStatus) {
            lastStatus = state.status;
            await emitEvent(ctx.job.id, ctx.workspace.id, "editor", "started", STATUS_MESSAGE[state.status]);
          }
          if (progress !== lastProgress && state.status !== "failed") {
            lastProgress = Math.max(lastProgress, progress);
            await setProgress(ctx.job.id, lastProgress);
            await renderManifests.setRender(manifestId, { progress: lastProgress });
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
