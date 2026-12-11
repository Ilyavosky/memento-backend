import { randomUUID } from "node:crypto";
import { renderManifests, storyPlans } from "../../db/repositories.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { deliverableKey, putObject } from "../../integrations/storage/r2.js";
import type { JobContext } from "../context.js";
import { emitEvent, setProgress, setWorkspaceStatus } from "../queue.js";

async function nextVersion(workspaceId: string, kind: "video" | "timeline"): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from("deliverables")
    .select("version")
    .eq("workspace_id", workspaceId)
    .eq("kind", kind)
    .order("version", { ascending: false })
    .limit(1);
  if (error) throw new Error(`No se pudo calcular la version: ${error.message}`);
  return ((data?.[0]?.version as number | undefined) ?? 0) + 1;
}

export async function handleDelivery(ctx: JobContext): Promise<void> {
  const existing = await supabaseAdmin
    .from("deliverables")
    .select("id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("job_id", ctx.job.id)
    .eq("kind", "video")
    .limit(1);
  if ((existing.data?.length ?? 0) > 0) {
    await setWorkspaceStatus(ctx.workspace.id, "ready");
    return;
  }

  const manifest = await renderManifests.latestDone(ctx.workspace.id);
  if (!manifest || !manifest.render.url) throw new Error("No hay un render terminado para entregar");

  await emitEvent(ctx.job.id, ctx.workspace.id, null, "started", "Guardando el video en tu espacio");
  const response = await fetch(manifest.render.url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`No se pudo descargar el video (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error("El video descargado esta vacio");
  await setProgress(ctx.job.id, 60);

  const videoId = randomUUID();
  const videoKey = deliverableKey(ctx.workspace.id, videoId, ".mp4");
  await putObject(videoKey, bytes, "video/mp4");

  const plan = await storyPlans.latestApproved(ctx.workspace.id);
  const videoVersion = await nextVersion(ctx.workspace.id, "video");
  const video = await supabaseAdmin.from("deliverables").insert({
    id: videoId,
    workspace_id: ctx.workspace.id,
    job_id: ctx.job.id,
    kind: "video",
    status: "ready",
    version: videoVersion,
    mime_type: "video/mp4",
    size_bytes: bytes.length,
    r2_key: videoKey,
    metadata: {
      planVersion: manifest.planVersion,
      manifestVersion: manifest.version,
      orientation: manifest.output.orientation,
      title: plan?.title ?? null,
    },
  });
  if (video.error) throw new Error(`No se pudo registrar el video: ${video.error.message}`);

  if (plan) {
    const timelineId = randomUUID();
    const timelineKey = deliverableKey(ctx.workspace.id, timelineId, ".json");
    const timelineBytes = Buffer.from(
      JSON.stringify({ title: plan.title, tone: plan.tone, moments: plan.moments, design: plan.design }, null, 2),
      "utf8",
    );
    await putObject(timelineKey, timelineBytes, "application/json");
    const timeline = await supabaseAdmin.from("deliverables").insert({
      id: timelineId,
      workspace_id: ctx.workspace.id,
      job_id: ctx.job.id,
      kind: "timeline",
      status: "ready",
      version: await nextVersion(ctx.workspace.id, "timeline"),
      mime_type: "application/json",
      size_bytes: timelineBytes.length,
      r2_key: timelineKey,
      metadata: { planVersion: plan.version },
    });
    if (timeline.error) console.error("timeline deliverable failed", timeline.error.message);
  }

  await setWorkspaceStatus(ctx.workspace.id, "ready");
  await emitEvent(ctx.job.id, ctx.workspace.id, null, "succeeded", "Tu video esta listo");
}
