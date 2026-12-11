import { fallbackBrief, runComposer } from "../../agents/composer/composer.js";
import { runDesigner } from "../../agents/designer/designer.js";
import { runNarrator, toPlanMoments } from "../../agents/narrator/narrator.js";
import { runReviewer } from "../../agents/reviewer/reviewer.js";
import { DEFAULT_MAX_DURATION_SECONDS } from "../../lib/constants.js";
import { mediaAnalysis, storyPlans } from "../../db/repositories.js";
import type { MusicBrief, StoryPlanDoc } from "../../db/mongo-types.js";
import { supabaseAdmin } from "../../db/supabase.js";
import type { AssetRow } from "../../types/db.js";
import type { JobContext } from "../context.js";
import {
  emitEvent,
  enqueueJob,
  renderQuotaAvailable,
  setWorkspaceStatus,
} from "../queue.js";

const MAX_NARRATOR_ATTEMPTS = 2;

export async function handleStoryboard(ctx: JobContext): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from("assets")
    .select("*")
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .eq("status", "ready");
  if (error) throw new Error(`No se pudieron leer los archivos: ${error.message}`);
  const assets = (data ?? []) as AssetRow[];

  const analyses = (await mediaAnalysis.latestForMedia(ctx.workspace.id, assets.map((asset) => asset.id))).filter(
    (analysis) => !analysis.duplicateOfMediaId,
  );
  const visual = analyses.filter((analysis) => analysis.kind === "photo" || analysis.kind === "video");
  if (visual.length === 0) throw new Error("No hay fotos ni videos analizados para armar la historia");

  const notesByMedia = new Map<string, string>();
  for (const asset of assets) {
    if (asset.context_note && asset.kind !== "note") notesByMedia.set(asset.id, asset.context_note);
  }

  const maxDuration = ctx.workspace.settings.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS;
  const orientation = ctx.workspace.settings.orientation ?? "vertical";
  const maxMoments = Math.min(20, visual.length);

  const musicEnabled = ctx.workspace.settings.music !== "off";
  const musicRequest = ctx.workspace.settings.musicPrompt?.trim() || null;
  let brief: MusicBrief | null = null;
  let feedback: string[] = [];
  let finalPlan: Pick<StoryPlanDoc, "title" | "moments" | "design"> | null = null;
  let lastErrors: string[] = [];

  for (let attempt = 1; attempt <= MAX_NARRATOR_ATTEMPTS; attempt += 1) {
    const narration = await runNarrator(ctx, { analyses, notesByMedia, maxMoments, feedback });
    const moments = toPlanMoments(narration);
    if (!brief) {
      brief = musicEnabled
        ? await runComposer(ctx, { title: narration.title, moments, userRequest: musicRequest })
        : fallbackBrief(ctx.workspace.tone, null);
    }
    const designed = await runDesigner(ctx, { moments, orientation, maxDurationSeconds: maxDuration, brief, analyses: visual });
    const design = musicEnabled ? { ...designed, music: { brief } } : designed;
    const review = await runReviewer(ctx, { moments, design, analyses, maxDurationSeconds: maxDuration });
    if (review.passed) {
      finalPlan = { title: narration.title, moments, design };
      break;
    }
    feedback = review.errors;
    lastErrors = review.errors;
  }

  if (!finalPlan) throw new Error(`La historia no paso la revision: ${lastErrors.slice(0, 3).join(" | ")}`);

  const version = await storyPlans.nextVersion(ctx.workspace.id);
  const now = new Date();
  await storyPlans.insertDraft({
    workspaceId: ctx.workspace.id,
    jobId: ctx.job.id,
    version,
    status: "draft",
    tone: ctx.workspace.tone,
    title: finalPlan.title,
    moments: finalPlan.moments,
    design: finalPlan.design,
    createdAt: now,
    updatedAt: now,
  });

  const autoApprove = ctx.workspace.settings.autoApprove !== false;
  if (!autoApprove) {
    await setWorkspaceStatus(ctx.workspace.id, "collecting");
    await emitEvent(ctx.job.id, ctx.workspace.id, null, "succeeded", "La historia esta lista para tu aprobacion");
    return;
  }

  const quota = await renderQuotaAvailable(ctx.workspace.id, ctx.workspace.max_renders);
  if (!quota) {
    await setWorkspaceStatus(ctx.workspace.id, "collecting");
    await emitEvent(ctx.job.id, ctx.workspace.id, null, "skipped", "Historia lista, pero se alcanzo el maximo de renders");
    return;
  }

  await storyPlans.approve(ctx.workspace.id, version, ctx.job.requested_by);
  await enqueueJob({
    workspaceId: ctx.workspace.id,
    requestedBy: ctx.job.requested_by,
    stage: "render",
    payload: { planVersion: version },
    idempotencyKey: `approve:${version}`,
  });
  await emitEvent(ctx.job.id, ctx.workspace.id, null, "succeeded", "Historia aprobada automaticamente");
}
