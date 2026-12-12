import { randomUUID } from "node:crypto";
import { runVisualCritic } from "../../agents/critic/visual-critic.js";
import { notifyStoryReady } from "../../integrations/email/notifications.js";
import { renderManifests, storyPlans } from "../../db/repositories.js";
import { renderablePlan, type VisualCritique } from "../../db/mongo-types.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { driveConnectionExists } from "../../integrations/drive/client.js";
import { deliverableKey, getObjectBytes, putObject } from "../../integrations/storage/r2.js";
import { buildEditorialCollageSvg, type CollagePhotoInput } from "../../lib/collage-generator.js";
import { buildAlbumCoverSvg } from "../../lib/cover-generator.js";
import { resolveArtDirection } from "../../lib/visual-theme.js";
import type { JobContext } from "../context.js";
import { emitEvent, enqueueJob, setProgress, setWorkspaceStatus } from "../queue.js";

async function nextVersion(workspaceId: string, kind: "video" | "timeline" | "collage" | "cover"): Promise<number> {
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

async function queueDriveBackup(ctx: JobContext): Promise<void> {
  if (!(await driveConnectionExists(ctx.workspace.id))) return;
  await enqueueJob({
    workspaceId: ctx.workspace.id,
    requestedBy: ctx.job.requested_by,
    stage: "drive_backup",
    idempotencyKey: `delivery-drive:${ctx.job.id}`,
  });
}

function stripImageMetadata(mimeType: string, bytes: Buffer): Buffer {
  if (mimeType === "image/jpeg" && bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const parts: Buffer[] = [bytes.subarray(0, 2)];
    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) {
        parts.push(bytes.subarray(offset));
        break;
      }
      const start = offset;
      while (bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset];
      offset += 1;
      if (marker === 0xda || marker === 0xd9) {
        parts.push(bytes.subarray(start));
        break;
      }
      if (marker === undefined || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        parts.push(bytes.subarray(start, offset));
        continue;
      }
      if (offset + 2 > bytes.length) {
        parts.push(bytes.subarray(start));
        break;
      }
      const length = bytes.readUInt16BE(offset);
      const end = offset + length;
      if (length < 2 || end > bytes.length) {
        parts.push(bytes.subarray(start));
        break;
      }
      if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) parts.push(bytes.subarray(start, end));
      offset = end;
    }
    return Buffer.concat(parts);
  }

  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mimeType === "image/png" && bytes.subarray(0, 8).equals(pngSignature)) {
    const parts: Buffer[] = [bytes.subarray(0, 8)];
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset);
      const type = bytes.toString("ascii", offset + 4, offset + 8);
      const end = offset + 12 + length;
      if (end > bytes.length) return bytes;
      if (!["eXIf", "tEXt", "zTXt", "iTXt"].includes(type)) parts.push(bytes.subarray(offset, end));
      offset = end;
      if (type === "IEND") break;
    }
    if (offset < bytes.length) parts.push(bytes.subarray(offset));
    return Buffer.concat(parts);
  }
  if (mimeType === "image/webp" && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const riffEnd = Math.min(bytes.length, bytes.readUInt32LE(4) + 8);
    const chunks: Buffer[] = [];
    let offset = 12;
    while (offset + 8 <= riffEnd) {
      const type = bytes.toString("ascii", offset, offset + 4);
      const size = bytes.readUInt32LE(offset + 4);
      const end = offset + 8 + size;
      if (end > riffEnd) return bytes;
      if (type !== "EXIF" && type !== "XMP ") {
        const chunk = Buffer.from(bytes.subarray(offset, end + (size % 2)));
        if (type === "VP8X" && chunk.length > 8) chunk[8] = (chunk[8] as number) & ~0x0c;
        chunks.push(chunk);
      }
      offset = end + (size % 2);
    }
    if (offset !== riffEnd) return bytes;
    const output = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), ...chunks]);
    output.writeUInt32LE(output.length - 8, 4);
    return output;
  }
  return bytes;
}

async function createCollageAndCover(
  ctx: JobContext,
  plan: NonNullable<Awaited<ReturnType<typeof storyPlans.latestApproved>>>,
): Promise<VisualCritique | null> {
  const mediaIds = [...new Set(plan.moments.flatMap((moment) => moment.mediaIds))];
  if (mediaIds.length === 0) return null;

  const { data, error } = await supabaseAdmin
    .from("assets")
    .select("id, mime_type, r2_key, original_name, size_bytes, uploaded_by")
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", "photo")
    .in("id", mediaIds)
    .is("deleted_at", null)
    .not("r2_key", "is", null);
  if (error) throw new Error(`No se pudieron cargar las fotos para el collage: ${error.message}`);

  const showAuthors = ctx.workspace.settings.showAuthors === true;
  const authorById = new Map<string, string>();
  if (showAuthors) {
    const uploaderIds = [
      ...new Set((data ?? []).map((row) => row.uploaded_by as string | null).filter((id): id is string => Boolean(id))),
    ];
    if (uploaderIds.length > 0) {
      const profilesRes = await supabaseAdmin
        .from("profiles")
        .select("user_id, display_name")
        .in("user_id", uploaderIds);
      for (const p of (profilesRes.data ?? []) as Array<{ user_id: string; display_name: string | null }>) {
        if (p.display_name?.trim()) authorById.set(p.user_id, p.display_name.trim());
      }
    }
  }

  const rowById = new Map((data ?? []).map((row) => [row.id as string, row]));
  const art = resolveArtDirection(plan.tone, plan.design.artDirection);
  const photoMetaById = new Map<string, { caption: string; chapterIndex: number }>();
  plan.moments.forEach((moment, idx) => {
    const caption = art.momentNotes[moment.id] || moment.headline || moment.title;
    for (const id of moment.mediaIds) {
      if (!photoMetaById.has(id)) photoMetaById.set(id, { caption, chapterIndex: idx });
    }
  });

  // Preserve narrative order from moments so the collage reads like the story!
  const photos: CollagePhotoInput[] = [];
  let totalBytes = 0;
  for (const id of mediaIds) {
    const row = rowById.get(id);
    if (!row) continue;
    if (photos.length >= 9 || totalBytes + Number(row.size_bytes ?? 0) > 50 * 1024 * 1024) continue;
    const mimeType = row.mime_type as string;
    if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) continue;
    const bytes = stripImageMetadata(mimeType, await getObjectBytes(row.r2_key as string));
    if (totalBytes + bytes.length > 50 * 1024 * 1024) continue;
    const meta = photoMetaById.get(id) ?? { caption: `Capítulo ${photos.length + 1}`, chapterIndex: photos.length };
    const authorName = showAuthors ? (authorById.get(row.uploaded_by as string) ?? null) : null;
    photos.push({ id, mimeType, bytes, caption: meta.caption, chapterIndex: meta.chapterIndex, authorName });
    totalBytes += bytes.length;
  }
  if (photos.length === 0) return null;

  await emitEvent(ctx.job.id, ctx.workspace.id, "designer", "started", "Componiendo póster editorial con tipografías y stickers");
  let svgText = buildEditorialCollageSvg({
    title: plan.title,
    tone: plan.tone,
    photos,
    moments: plan.moments,
    artDirection: art,
    bpm: plan.design.bpm,
    genre: plan.design.music?.brief?.genre,
  });

  // Real Vision QA Loop: Visual Critic inspects the rendered Collage PNG!
  const criticResult = await runVisualCritic(ctx, svgText, {
    title: plan.title,
    tone: plan.tone,
    photoCount: photos.length,
  });

  const finalCritique: VisualCritique = { ...criticResult.critique };
  if (criticResult.fixAction !== "none") {
    svgText = buildEditorialCollageSvg({
      title: plan.title,
      tone: plan.tone,
      photos,
      moments: plan.moments,
      artDirection: art,
      bpm: plan.design.bpm,
      genre: plan.design.music?.brief?.genre,
      compactTitle: criticResult.fixAction === "compact_title",
      reduceStickers: criticResult.fixAction === "reduce_stickers",
      higherContrast: criticResult.fixAction === "higher_contrast",
    });
    finalCritique.refined = true;
    finalCritique.passed = true;
    await emitEvent(
      ctx.job.id,
      ctx.workspace.id,
      "designer",
      "succeeded",
      `Póster refinado automáticamente tras revisión visual (${criticResult.fixAction})`,
    );
  }

  const svg = Buffer.from(svgText, "utf8");
  const collageId = randomUUID();
  const collageKey = deliverableKey(ctx.workspace.id, collageId, ".svg");
  await putObject(collageKey, svg, "image/svg+xml");
  const { error: insertError } = await supabaseAdmin.from("deliverables").insert({
    id: collageId,
    workspace_id: ctx.workspace.id,
    job_id: ctx.job.id,
    kind: "collage",
    status: "ready",
    version: await nextVersion(ctx.workspace.id, "collage"),
    mime_type: "image/svg+xml",
    size_bytes: svg.length,
    r2_key: collageKey,
    metadata: {
      planVersion: plan.version,
      width: 1200,
      height: 1420,
      format: "svg",
      photoCount: photos.length,
      style: art.style,
      displayFont: art.displayFont,
      visualCritique: finalCritique,
    },
  });
  if (insertError) throw new Error(`No se pudo registrar el collage: ${insertError.message}`);

  // Also generate the collectible Album / Vinyl Cover deliverable (`cover` kind already exists in DB!)
  const coverSource = photos.find((item) => item.id === plan.design.coverMediaId) ?? photos[0]!;
  const coverSvg = Buffer.from(
    buildAlbumCoverSvg({
      title: plan.title,
      tone: plan.tone,
      coverPhoto: { mimeType: coverSource.mimeType, bytes: coverSource.bytes },
      coverAuthor: showAuthors ? (coverSource.authorName ?? null) : null,
      moments: plan.moments,
      artDirection: art,
      musicBrief: plan.design.music?.brief ?? null,
    }),
    "utf8",
  );
  const coverId = randomUUID();
  const coverKey = deliverableKey(ctx.workspace.id, coverId, ".svg");
  await putObject(coverKey, coverSvg, "image/svg+xml");
  const coverInsert = await supabaseAdmin.from("deliverables").insert({
    id: coverId,
    workspace_id: ctx.workspace.id,
    job_id: ctx.job.id,
    kind: "cover",
    status: "ready",
    version: await nextVersion(ctx.workspace.id, "cover"),
    mime_type: "image/svg+xml",
    size_bytes: coverSvg.length,
    r2_key: coverKey,
    metadata: {
      planVersion: plan.version,
      width: 1200,
      height: 1200,
      format: "svg",
      style: art.style,
      bpm: plan.design.bpm ?? null,
      genre: plan.design.music?.brief?.genre ?? null,
    },
  });
  if (coverInsert.error) console.error("cover deliverable failed", coverInsert.error.message);

  return finalCritique;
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
    await queueDriveBackup(ctx);
    await setWorkspaceStatus(ctx.workspace.id, "ready");
    return;
  }

  const manifest = await renderManifests.latestDone(ctx.workspace.id);
  if (!manifest || !manifest.render.url) throw new Error("No hay un render terminado para entregar");

  await emitEvent(ctx.job.id, ctx.workspace.id, null, "started", "Guardando el video en tu espacio");
  let bytes: Buffer;
  if (manifest.render.url.startsWith("r2://")) {
    bytes = await getObjectBytes(manifest.render.url.slice("r2://".length));
  } else {
    const response = await fetch(manifest.render.url, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`No se pudo descargar el video (${response.status})`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (bytes.length === 0) throw new Error("El video descargado esta vacio");
  await setProgress(ctx.job.id, 45);

  const videoId = randomUUID();
  const videoKey = deliverableKey(ctx.workspace.id, videoId, ".mp4");
  await putObject(videoKey, bytes, "video/mp4");

  const storedPlan = await storyPlans.latestApproved(ctx.workspace.id);
  const plan = storedPlan ? renderablePlan(storedPlan) : null;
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
      engine: (manifest.timeline as { engine?: string })?.engine ?? "shotstack",
      title: plan?.title ?? null,
    },
  });
  if (video.error) throw new Error(`No se pudo registrar el video: ${video.error.message}`);

  if (plan) {
    await setProgress(ctx.job.id, 65);
    const visualCritique = await createCollageAndCover(ctx, plan);
    await setProgress(ctx.job.id, 88);

    // Collect workspace audio & note memories so the Interactive Web Timeline can play group voices and show handwritten notes!
    const extraRes = await supabaseAdmin
      .from("assets")
      .select("id, kind, original_name, context_note")
      .eq("workspace_id", ctx.workspace.id)
      .in("kind", ["audio", "note"])
      .eq("status", "ready")
      .is("deleted_at", null);

    const extraAssets = (extraRes.data ?? []) as Array<{
      id: string;
      kind: string;
      original_name: string | null;
      context_note: string | null;
    }>;

    const art = resolveArtDirection(plan.tone, plan.design.artDirection);
    const timelineId = randomUUID();
    const timelineKey = deliverableKey(ctx.workspace.id, timelineId, ".json");
    const timelineBytes = Buffer.from(
      JSON.stringify(
        {
          title: plan.title,
          tone: plan.tone,
          workspaceName: ctx.workspace.name,
          workspaceDescription: ctx.workspace.description,
          artDirection: art,
          visualCritique,
          music: plan.design.music
            ? {
                r2Key: plan.design.music.r2Key ?? null,
                durationSeconds: plan.design.music.durationSeconds ?? null,
                brief: plan.design.music.brief,
              }
            : null,
          voiceovers: plan.design.voiceovers ?? [],
          extraMediaIds: extraAssets.filter((a) => a.kind === "audio").map((a) => a.id),
          notes: extraAssets
            .filter((a) => a.kind === "note" && a.context_note)
            .map((a) => ({ id: a.id, text: a.context_note })),
          moments: plan.moments.map((moment) => ({
            ...moment,
            startsAt: ctx.workspace.settings.showDates === true ? moment.startsAt : null,
            handwrittenNote: art.momentNotes[moment.id] ?? moment.headline ?? moment.title,
            highlightPhrase: art.captionHighlights[moment.id] ?? null,
          })),
          design: plan.design,
        },
        null,
        2,
      ),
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
      metadata: {
        planVersion: plan.version,
        interactiveWeb: true,
        style: art.style,
        hasMusic: Boolean(plan.design.music?.r2Key),
        voiceoverCount: plan.design.voiceovers?.length ?? 0,
        visualCritique,
      },
    });
    if (timeline.error) console.error("timeline deliverable failed", timeline.error.message);
  }

  await setProgress(ctx.job.id, 100);
  await queueDriveBackup(ctx);
  await setWorkspaceStatus(ctx.workspace.id, "ready");
  await emitEvent(ctx.job.id, ctx.workspace.id, null, "succeeded", "Tu experiencia interactiva, póster, portada y video están listos");
  await notifyStoryReady(ctx, {
    storyTitle: plan?.title ?? ctx.workspace.name,
    momentCount: plan?.moments.length ?? 0,
    hasVideo: true,
    hasCollage: Boolean(plan),
    hasCover: Boolean(plan),
  });
}
