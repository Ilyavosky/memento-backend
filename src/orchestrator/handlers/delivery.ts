import { randomUUID } from "node:crypto";
import { renderManifests, storyPlans } from "../../db/repositories.js";
import { renderablePlan } from "../../db/mongo-types.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { driveConnectionExists } from "../../integrations/drive/client.js";
import { deliverableKey, getObjectBytes, putObject } from "../../integrations/storage/r2.js";
import type { JobContext } from "../context.js";
import { emitEvent, enqueueJob, setProgress, setWorkspaceStatus } from "../queue.js";

async function nextVersion(workspaceId: string, kind: "video" | "timeline" | "collage"): Promise<number> {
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

function xml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function collageTitleLines(value: string, maxChars = 32): string[] {
  const words = value.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (!line && word.length > maxChars) {
      lines.push(`${word.slice(0, maxChars - 1)}…`);
      continue;
    }
    if (line && `${line} ${word}`.length > maxChars) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
    if (lines.length === 1 && line.length > maxChars) {
      line = `${line.slice(0, maxChars - 1)}…`;
      break;
    }
  }
  if (line) lines.push(line);
  if (lines.length > 2) lines.length = 2;
  if (!lines.length) return ["Nuestros recuerdos"];
  const joined = lines.join(" ");
  if (joined.length < value.trim().length && lines.length === 2) {
    const last = lines[1] ?? "";
    lines[1] = `${last.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
  }
  return lines;
}

const COLLAGE_STYLE = {
  warm: { canvas: "#FFF8F1", panel: "#F15946", panelText: "#FFFFFF", accent: "#F9C22E", displayFont: "Arapey" },
  funny: { canvas: "#FFF8E5", panel: "#F9C22E", panelText: "#0C090D", accent: "#53B3CB", displayFont: "Permanent Marker" },
  nostalgic: { canvas: "#F7F0E8", panel: "#0C090D", panelText: "#FFFFFF", accent: "#F9C22E", displayFont: "Arapey" },
  epic: { canvas: "#FFF6F5", panel: "#E01A4F", panelText: "#FFFFFF", accent: "#F9C22E", displayFont: "Montserrat" },
  minimal: { canvas: "#F8F7F6", panel: "#0C090D", panelText: "#FFFFFF", accent: "#53B3CB", displayFont: "Work Sans" },
} as const;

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

async function createCollage(ctx: JobContext, plan: NonNullable<Awaited<ReturnType<typeof storyPlans.latestApproved>>>): Promise<void> {
  const mediaIds = [...new Set(plan.moments.flatMap((moment) => moment.mediaIds))];
  if (mediaIds.length === 0) return;
  const { data, error } = await supabaseAdmin
    .from("assets")
    .select("id, mime_type, r2_key, original_name, size_bytes")
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", "photo")
    .in("id", mediaIds)
    .is("deleted_at", null)
    .not("r2_key", "is", null);
  if (error) throw new Error(`No se pudieron cargar las fotos para el collage: ${error.message}`);

  const photos: Array<{ id: string; mimeType: string; bytes: Buffer }> = [];
  let totalBytes = 0;
  for (const row of data ?? []) {
    if (photos.length >= 9 || totalBytes + Number(row.size_bytes ?? 0) > 50 * 1024 * 1024) continue;
    const mimeType = row.mime_type as string;
    if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) continue;
    const bytes = stripImageMetadata(mimeType, await getObjectBytes(row.r2_key as string));
    if (totalBytes + bytes.length > 50 * 1024 * 1024) continue;
    photos.push({ id: row.id as string, mimeType, bytes });
    totalBytes += bytes.length;
  }
  if (photos.length === 0) return;

  const width = 1200;
  const height = 1200;
  const columns = photos.length === 1 ? 1 : Math.min(3, photos.length);
  const rows = Math.ceil(photos.length / columns);
  const margin = 52;
  const gap = 24;
  const boardTop = 126;
  const boardBottom = 938;
  const cellWidth = (width - margin * 2 - gap * (columns - 1)) / columns;
  const cellHeight = (boardBottom - boardTop - gap * (rows - 1)) / rows;
  const theme = COLLAGE_STYLE[plan.tone];
  const images = photos.map((photo, index) => {
    const x = margin + (index % columns) * (cellWidth + gap);
    const y = boardTop + Math.floor(index / columns) * (cellHeight + gap);
    const rotation = [-1.2, 1, 0.7, -0.9, 1.1, -0.6, 0.8, -1, 0.5][index % 9] ?? 0;
    const imageHeight = cellHeight - 48;
    const data = `data:${photo.mimeType};base64,${photo.bytes.toString("base64")}`;
    return `<g transform="rotate(${rotation} ${x + cellWidth / 2} ${y + cellHeight / 2})"><rect x="${x}" y="${y}" width="${cellWidth}" height="${cellHeight}" rx="18" fill="#FFFFFF" filter="url(#card-shadow)"/><image x="${x + 12}" y="${y + 12}" width="${cellWidth - 24}" height="${imageHeight}" preserveAspectRatio="xMidYMid slice" clip-path="url(#clip-${index})" href="${data}"/><rect x="${x + 16}" y="${y + cellHeight - 27}" width="34" height="7" rx="4" fill="${theme.accent}"/><text x="${x + 62}" y="${y + cellHeight - 21}" fill="#5D565C" font-family="Work Sans,Arial,sans-serif" font-size="12" font-weight="700" letter-spacing="1">RECUERDO ${String(index + 1).padStart(2, "0")}</text></g>`;
  }).join("");
  const clips = photos.map((_, index) => {
    const x = margin + (index % columns) * (cellWidth + gap);
    const y = boardTop + Math.floor(index / columns) * (cellHeight + gap);
    return `<clipPath id="clip-${index}"><rect x="${x + 12}" y="${y + 12}" width="${cellWidth - 24}" height="${cellHeight - 48}" rx="12"/></clipPath>`;
  }).join("");
  const titleLines = collageTitleLines(plan.title).map(xml);
  const title = `<text x="64" y="1018" fill="${theme.panelText}" font-family="${theme.displayFont},Arial,sans-serif" font-size="54" font-weight="700"><tspan x="64" dy="0">${titleLines[0]}</tspan>${titleLines[1] ? `<tspan x="64" dy="62">${titleLines[1]}</tspan>` : ""}</text>`;
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="4096" height="4096" viewBox="0 0 ${width} ${height}"><defs>${clips}<filter id="card-shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="8" stdDeviation="9" flood-color="#0C090D" flood-opacity=".16"/></filter></defs><rect width="${width}" height="${height}" fill="${theme.canvas}"/><circle cx="1130" cy="92" r="112" fill="${theme.accent}" fill-opacity=".22"/><circle cx="44" cy="906" r="108" fill="#F15946" fill-opacity=".12"/><text x="58" y="76" fill="#0C090D" font-family="Work Sans,Arial,sans-serif" font-size="25" font-weight="800" letter-spacing="4">MEMENTO</text><rect x="946" y="49" width="192" height="42" rx="21" fill="${theme.accent}"/><text x="1042" y="76" text-anchor="middle" fill="#0C090D" font-family="Work Sans,Arial,sans-serif" font-size="14" font-weight="700" letter-spacing="1">${photos.length} FOTOS</text>${images}<rect y="958" width="${width}" height="242" fill="${theme.panel}"/><rect x="64" y="982" width="56" height="6" rx="3" fill="${theme.accent}"/><text x="64" y="1008" fill="${theme.panelText}" fill-opacity=".82" font-family="Work Sans,Arial,sans-serif" font-size="14" font-weight="700" letter-spacing="2">RECUERDOS COMPARTIDOS</text>${title}<circle cx="1125" cy="1080" r="68" fill="${theme.accent}" fill-opacity=".25"/></svg>`,
    "utf8",
  );
  const id = randomUUID();
  const key = deliverableKey(ctx.workspace.id, id, ".svg");
  await putObject(key, svg, "image/svg+xml");
  const { error: insertError } = await supabaseAdmin.from("deliverables").insert({
    id,
    workspace_id: ctx.workspace.id,
    job_id: ctx.job.id,
    kind: "collage",
    status: "ready",
    version: await nextVersion(ctx.workspace.id, "collage"),
    mime_type: "image/svg+xml",
    size_bytes: svg.length,
    r2_key: key,
    metadata: { planVersion: plan.version, width: 4096, height: 4096, format: "svg", photoCount: photos.length },
  });
  if (insertError) throw new Error(`No se pudo registrar el collage: ${insertError.message}`);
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
  const response = await fetch(manifest.render.url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`No se pudo descargar el video (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error("El video descargado esta vacio");
  await setProgress(ctx.job.id, 60);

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
      title: plan?.title ?? null,
    },
  });
  if (video.error) throw new Error(`No se pudo registrar el video: ${video.error.message}`);

  if (plan) {
    const timelineId = randomUUID();
    const timelineKey = deliverableKey(ctx.workspace.id, timelineId, ".json");
    const timelineBytes = Buffer.from(
      JSON.stringify({
        title: plan.title,
        tone: plan.tone,
        moments: plan.moments.map((moment) => ({
          ...moment,
          startsAt: ctx.workspace.settings.showDates === true ? moment.startsAt : null,
        })),
        design: plan.design,
      }, null, 2),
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
    await createCollage(ctx, plan);
  }

  await queueDriveBackup(ctx);
  await setWorkspaceStatus(ctx.workspace.id, "ready");
  await emitEvent(ctx.job.id, ctx.workspace.id, null, "succeeded", "Tu video esta listo");
}
