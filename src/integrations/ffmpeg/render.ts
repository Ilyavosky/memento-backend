import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { env } from "../../config/env.js";
import type { ArtDirection, DesignTransition, PlanDesign, PlanMoment } from "../../db/mongo-types.js";
import {
  MEMENTO_MARK_ASPECT,
  MEMENTO_PALETTE,
  renderMementoLockupSvg,
  renderMementoMarkSvg,
  renderSvgToPng,
  resolveArtDirection,
  wrapText,
  xmlEscape,
} from "../../lib/visual-theme.js";
import type { Orientation, Tone } from "../../types/db.js";
import { layoutTimeline } from "../shotstack/edit.js";

const execFileAsync = promisify(execFile);

export interface FfmpegMediaAsset {
  id: string;
  kind: "photo" | "video";
  filePath: string;
  aspect?: number;
  focus?: { x: number; y: number };
  authorName?: string | null;
}

export interface FfmpegVoiceoverInput {
  momentId: string;
  filePath: string;
  durationSeconds?: number;
}

export interface FfmpegRenderInput {
  title: string;
  closingText: string;
  tone: Tone;
  moments: PlanMoment[];
  design: PlanDesign;
  mediaById: Map<string, FfmpegMediaAsset>;
  musicPath?: string | null;
  musicVolume?: number;
  voiceovers?: FfmpegVoiceoverInput[];
  resolution?: "hd" | "1080";
  onProgress?: (percent: number, message: string) => Promise<void> | void;
}

export interface FfmpegRenderResult {
  mp4Bytes: Buffer;
  totalSeconds: number;
  width: number;
  height: number;
}

let ffmpegChecked: boolean | null = null;

export async function isFfmpegAvailable(): Promise<boolean> {
  if (ffmpegChecked !== null) return ffmpegChecked;
  try {
    await execFileAsync(env.FFMPEG_PATH, ["-version"], { timeout: 5000 });
    ffmpegChecked = true;
  } catch {
    ffmpegChecked = false;
  }
  return ffmpegChecked;
}

function viewportFor(orientation: Orientation, resolution: "hd" | "1080"): { width: number; height: number } {
  const high = resolution === "1080";
  if (orientation === "horizontal") return high ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
  if (orientation === "square") return high ? { width: 1080, height: 1080 } : { width: 720, height: 720 };
  return high ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
}

function luminance(hex: string): number {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return 0.5;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function inkOn(bgHex: string): string {
  return luminance(bgHex) > 0.62 ? MEMENTO_PALETTE.ink : MEMENTO_PALETTE.white;
}

function xfadeName(transition: DesignTransition | undefined): string {
  switch (transition) {
    case "slide":
      return "slideleft";
    case "wipe":
      return "wipeleft";
    case "carousel":
      return "smoothleft";
    case "zoom":
      return "circleopen";
    case "none":
      return "fade";
    default:
      return "fade";
  }
}

async function runFfmpeg(args: string[], timeoutMs = 240_000): Promise<void> {
  try {
    await execFileAsync(env.FFMPEG_PATH, ["-y", "-hide_banner", "-loglevel", "error", ...args], {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? "";
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`FFmpeg error: ${(stderr || msg).slice(0, 600)}`);
  }
}

function splitCaptionChunks(text: string, maxWordsPerChunk = 6): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  if (words.length <= maxWordsPerChunk) return [clean];

  const chunks: string[] = [];
  let current: string[] = [];
  for (const word of words) {
    current.push(word);
    const endsClause = /[.,;:!?…]$/.test(word) && current.length >= 3;
    if (current.length >= maxWordsPerChunk || endsClause) {
      chunks.push(current.join(" "));
      current = [];
    }
  }
  if (current.length > 0) {
    if (current.length <= 2 && chunks.length > 0) {
      chunks[chunks.length - 1] = `${chunks[chunks.length - 1]} ${current.join(" ")}`;
    } else {
      chunks.push(current.join(" "));
    }
  }
  return chunks.slice(0, 4);
}

function renderIntroOverlayPng(
  width: number,
  height: number,
  title: string,
  art: ArtDirection,
  momentCount: number,
  bpm?: number,
): Buffer {
  const isWide = width > height;
  const padX = Math.round(width * 0.08);
  const titleLines = wrapText(title || "Nuestro Memento", isWide ? 24 : 16, 3).map(xmlEscape);
  const titleSize = Math.round((isWide ? 64 : 68) * (width / (isWide ? 1280 : 720)) * (titleLines.length > 2 ? 0.84 : 1));
  const lineH = Math.round(titleSize * 1.08);
  const centerY = Math.round(height * 0.46);
  const subtitle = xmlEscape((art.albumSubtitle || "HISTORIA COMPARTIDA").slice(0, 44));
  const sticker = art.stickerSet[0];
  const stickerSize = Math.round(Math.min(width, height) * 0.14);

  const pills = art.moodTags
    .slice(0, 3)
    .map((tag, idx) => {
      const label = xmlEscape(tag.toLocaleUpperCase("es"));
      const pillW = Math.max(88, label.length * 10 + 30);
      const totalApprox = art.moodTags.slice(0, 3).reduce((s, t) => s + Math.max(88, t.length * 10 + 30) + 12, -12);
      const prev = art.moodTags.slice(0, idx).reduce((s, t) => s + Math.max(88, t.length * 10 + 30) + 12, 0);
      const px = Math.round((width - totalApprox) / 2 + prev);
      const py = centerY + titleLines.length * lineH + 30;
      const bg = idx === 0 ? art.secondaryAccent : idx === 1 ? art.primaryAccent : art.tertiaryAccent;
      return `<rect x="${px}" y="${py}" width="${pillW}" height="34" rx="17" fill="${bg}"/>
              <text x="${px + pillW / 2}" y="${py + 22}" text-anchor="middle" fill="${inkOn(bg)}" font-family="'${art.monoFont}',monospace" font-size="13" font-weight="700" letter-spacing="1">${label}</text>`;
    })
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="vig" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0C090D" stop-opacity="0.58"/>
        <stop offset="45%" stop-color="#0C090D" stop-opacity="0.46"/>
        <stop offset="100%" stop-color="#0C090D" stop-opacity="0.88"/>
      </linearGradient>
      <filter id="tshadow" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="0" dy="8" stdDeviation="12" flood-color="#0C090D" flood-opacity="0.65"/>
      </filter>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#vig)"/>
    ${renderMementoLockupSvg({ x: padX, y: Math.round(height * 0.08), markHeight: 28, wordmarkColor: "#FFFFFF", wordmarkFont: art.bodyFont })}
    <text x="${width - padX}" y="${Math.round(height * 0.08) + 23}" text-anchor="end" fill="#F9C22E" font-family="'${art.monoFont}',monospace" font-size="14" font-weight="700" letter-spacing="1.4">${momentCount} CAPÍTULOS${bpm ? ` · ${bpm} BPM` : ""}</text>

    <rect x="${Math.round(width / 2 - Math.min(width - 64, Math.max(260, subtitle.length * 10.5 + 48)) / 2)}" y="${centerY - 84}" width="${Math.min(width - 64, Math.max(260, subtitle.length * 10.5 + 48))}" height="36" rx="18" fill="${art.primaryAccent}"/>
    <text x="${width / 2}" y="${centerY - 61}" text-anchor="middle" fill="${inkOn(art.primaryAccent)}" font-family="'${art.monoFont}',monospace" font-size="13" font-weight="700" letter-spacing="1.4">${subtitle}</text>

    <text x="${width / 2}" y="${centerY}" text-anchor="middle" fill="#FFFFFF" font-family="'${art.displayFont}','Syne',sans-serif" font-size="${titleSize}" font-weight="800" letter-spacing="-1" filter="url(#tshadow)">
      ${titleLines.map((line, i) => `<tspan x="${width / 2}" dy="${i === 0 ? 0 : lineH}">${line}</tspan>`).join("")}
    </text>

    ${pills}

    ${sticker ? `<g transform="translate(${width - padX - stickerSize} ${Math.round(height * 0.78)}) rotate(10)"><circle cx="${stickerSize / 2}" cy="${stickerSize / 2}" r="${stickerSize * 0.54}" fill="#FFFFFF" fill-opacity="0.96"/><g transform="scale(${(stickerSize / 80).toFixed(3)})">${sticker.svgMarkup}</g></g>` : ""}
  </svg>`;
  return renderSvgToPng(svg, width);
}

function renderOutroOverlayPng(
  width: number,
  height: number,
  title: string,
  closingText: string,
  art: ArtDirection,
  momentCount: number,
): Buffer {
  const sticker = art.stickerSet[1] ?? art.stickerSet[0];
  const stickerSize = Math.round(Math.min(width, height) * 0.14);
  const titleLines = wrapText(title, 22, 2).map(xmlEscape);
  const cy = Math.round(height * 0.46);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" fill="#0C090D" fill-opacity="0.78"/>
    <circle cx="${Math.round(width * 0.18)}" cy="${Math.round(height * 0.22)}" r="${Math.round(width * 0.24)}" fill="${art.primaryAccent}" fill-opacity="0.22"/>
    <circle cx="${Math.round(width * 0.84)}" cy="${Math.round(height * 0.76)}" r="${Math.round(width * 0.22)}" fill="${art.tertiaryAccent}" fill-opacity="0.2"/>
    ${sticker ? `<g transform="translate(${Math.round(width / 2 - stickerSize / 2)} ${cy - stickerSize - 56}) rotate(-6)"><circle cx="${stickerSize / 2}" cy="${stickerSize / 2}" r="${stickerSize * 0.54}" fill="#FFFFFF"/><g transform="scale(${(stickerSize / 80).toFixed(3)})">${sticker.svgMarkup}</g></g>` : ""}
    <text x="${width / 2}" y="${cy}" text-anchor="middle" fill="#FFFFFF" font-family="'${art.displayFont}','Syne',sans-serif" font-size="${Math.round(width * 0.068)}" font-weight="800">
      ${titleLines.map((l, i) => `<tspan x="${width / 2}" dy="${i === 0 ? 0 : Math.round(width * 0.078)}">${l}</tspan>`).join("")}
    </text>
    <rect x="${Math.round(width / 2 - 148)}" y="${cy + titleLines.length * Math.round(width * 0.075) + 28}" width="296" height="46" rx="23" fill="${art.secondaryAccent}"/>
    <text x="${width / 2}" y="${cy + titleLines.length * Math.round(width * 0.075) + 57}" text-anchor="middle" fill="${inkOn(art.secondaryAccent)}" font-family="'${art.monoFont}',monospace" font-size="16" font-weight="700" letter-spacing="1.4">${xmlEscape(closingText.toLocaleUpperCase("es"))}</text>
    ${renderMementoLockupSvg({ x: Math.round(width / 2), y: height - 132, markHeight: 28, wordmarkColor: "#FFFFFF", wordmarkFont: art.bodyFont, centered: true })}
    <text x="${width / 2}" y="${height - 68}" text-anchor="middle" fill="#FFFFFF" fill-opacity="0.65" font-family="'${art.monoFont}',monospace" font-size="13" font-weight="700" letter-spacing="1.5">${momentCount} CAPÍTULOS · RECUERDOS COMPARTIDOS</text>
  </svg>`;
  return renderSvgToPng(svg, width);
}

interface PolaroidGeometry {
  frameX: number;
  frameY: number;
  frameW: number;
  frameH: number;
  photoX: number;
  photoY: number;
  photoW: number;
  photoH: number;
}

function polaroidGeometry(width: number, height: number, photoAspect: number): PolaroidGeometry {
  const frameW = Math.round(width * 0.86);
  const pad = Math.round(width * 0.032);
  const bottomStrip = Math.round(height * 0.062);
  const photoW = frameW - pad * 2;
  const clampedAspect = Math.min(1.85, Math.max(0.9, photoAspect || 1.33));
  const rawPhotoH = Math.round(photoW / clampedAspect);
  const maxPhotoH = Math.round(height * 0.44);
  const minPhotoH = Math.round(height * 0.30);
  const photoH = Math.min(maxPhotoH, Math.max(minPhotoH, rawPhotoH));
  const frameH = photoH + pad + bottomStrip;
  const frameX = Math.round((width - frameW) / 2);
  const frameY = Math.round(height * 0.16);
  return {
    frameX,
    frameY,
    frameW,
    frameH,
    photoX: frameX + pad,
    photoY: frameY + pad,
    photoW,
    photoH,
  };
}

function renderPolaroidBackdropPng(
  width: number,
  height: number,
  geom: PolaroidGeometry,
  chapterIndex: number,
  totalChapters: number,
  chapterTitle: string,
  handwrittenNote: string,
  art: ArtDirection,
  authorName?: string | null,
): Buffer {
  const isFilm = art.style === "film35mm";
  const bg = isFilm ? "#120F14" : art.canvasColor;
  const fg = isFilm ? "#F6EFE6" : MEMENTO_PALETTE.ink;
  const sticker = art.stickerSet[chapterIndex % art.stickerSet.length];
  const progressRatio = (chapterIndex + 1) / Math.max(1, totalChapters);
  const barW = Math.round(width * 0.84);
  const barX = Math.round((width - barW) / 2);
  const note = xmlEscape(wrapText(handwrittenNote || chapterTitle, 30, 1)[0] ?? "");
  const badgeTitle = xmlEscape(wrapText(chapterTitle, 24, 1)[0] ?? `CAPÍTULO ${chapterIndex + 1}`).toLocaleUpperCase("es");

  const sprockets = isFilm
    ? Array.from({ length: 18 }, (_, i) => {
        const y = 40 + i * 70;
        return `<rect x="14" y="${y}" width="16" height="28" rx="4" fill="#F6EFE6" fill-opacity="0.32"/>
                <rect x="${width - 30}" y="${y}" width="16" height="28" rx="4" fill="#F6EFE6" fill-opacity="0.32"/>`;
      }).join("")
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <filter id="p-shadow" x="-15%" y="-15%" width="135%" height="140%">
        <feDropShadow dx="0" dy="18" stdDeviation="18" flood-color="#0C090D" flood-opacity="0.24"/>
      </filter>
      <pattern id="dots" width="26" height="26" patternUnits="userSpaceOnUse">
        <circle cx="4" cy="4" r="1.2" fill="${fg}" fill-opacity="0.06"/>
      </pattern>
    </defs>

    <rect width="${width}" height="${height}" fill="${bg}"/>
    <rect width="${width}" height="${height}" fill="url(#dots)"/>
    <circle cx="${Math.round(width * 0.9)}" cy="${Math.round(height * 0.12)}" r="${Math.round(width * 0.26)}" fill="${art.secondaryAccent}" fill-opacity="0.26"/>
    <circle cx="${Math.round(width * 0.1)}" cy="${Math.round(height * 0.84)}" r="${Math.round(width * 0.28)}" fill="${art.primaryAccent}" fill-opacity="0.2"/>
    <circle cx="${Math.round(width * 0.85)}" cy="${Math.round(height * 0.72)}" r="${Math.round(width * 0.18)}" fill="${art.tertiaryAccent}" fill-opacity="0.22"/>
    ${sprockets}

    <!-- Top Chapter Progress & Pill -->
    <rect x="${barX}" y="46" width="${barW}" height="5" rx="2.5" fill="${fg}" fill-opacity="0.16"/>
    <rect x="${barX}" y="46" width="${Math.round(barW * progressRatio)}" height="5" rx="2.5" fill="${art.primaryAccent}"/>

    <rect x="${barX}" y="70" width="${Math.min(barW, Math.max(210, badgeTitle.length * 10 + 96))}" height="38" rx="19" fill="${art.primaryAccent}"/>
    <text x="${barX + 18}" y="94" fill="${inkOn(art.primaryAccent)}" font-family="'${art.monoFont}',monospace" font-size="14" font-weight="700" letter-spacing="1">${String(chapterIndex + 1).padStart(2, "0")}/${String(totalChapters).padStart(2, "0")} · ${badgeTitle}</text>

    <!-- Editorial Polaroid Frame -->
    <g filter="url(#p-shadow)">
      <rect x="${geom.frameX}" y="${geom.frameY}" width="${geom.frameW}" height="${geom.frameH}" rx="22" fill="#FFFFFF" stroke="#0C090D" stroke-opacity="0.08" stroke-width="2"/>
      <rect x="${geom.photoX}" y="${geom.photoY}" width="${geom.photoW}" height="${geom.photoH}" rx="12" fill="#0C090D"/>
      <text x="${geom.photoX + 8}" y="${geom.frameY + geom.frameH - Math.round((geom.frameH - geom.photoH) * 0.28)}" fill="${MEMENTO_PALETTE.ink}" font-family="'${art.handFont}','Caveat',cursive" font-size="${Math.round(width * 0.05)}" font-weight="700">${note}</text>
      ${
        authorName
          ? `<text x="${geom.photoX + geom.photoW - 8}" y="${geom.frameY + geom.frameH - Math.round((geom.frameH - geom.photoH) * 0.28)}" text-anchor="end" fill="${MEMENTO_PALETTE.ink}" fill-opacity="0.62" font-family="'${art.monoFont}',monospace" font-size="${Math.max(12, Math.round(width * 0.018))}" font-weight="700">POR ${xmlEscape(authorName.slice(0, 18).toLocaleUpperCase("es"))}</text>`
          : ""
      }
    </g>

    <!-- Decorative Washi Tape at top of Polaroid -->
    <g transform="translate(${geom.frameX + geom.frameW / 2} ${geom.frameY + 2}) rotate(${chapterIndex % 2 === 0 ? -3 : 3})">
      <rect x="-64" y="-16" width="128" height="32" rx="4" fill="${art.secondaryAccent}" fill-opacity="0.82"/>
    </g>

    ${sticker ? `<g transform="translate(${geom.frameX + geom.frameW - 84} ${geom.frameY + geom.frameH - 54}) rotate(${chapterIndex % 2 === 0 ? 11 : -10})"><circle cx="48" cy="48" r="50" fill="#FFFFFF" stroke="#0C090D" stroke-opacity="0.12" stroke-width="2"/><g transform="translate(8 8) scale(1)">${sticker.svgMarkup}</g></g>` : ""}
  </svg>`;
  return renderSvgToPng(svg, width);
}

function renderFullBleedHudPng(
  width: number,
  height: number,
  chapterIndex: number,
  totalChapters: number,
  chapterTitle: string,
  art: ArtDirection,
  authorName?: string | null,
): Buffer {
  const barW = Math.round(width * 0.88);
  const barX = Math.round((width - barW) / 2);
  const progressRatio = (chapterIndex + 1) / Math.max(1, totalChapters);
  const label = xmlEscape(wrapText(chapterTitle, 26, 1)[0] ?? "").toLocaleUpperCase("es");
  const pillW = Math.min(barW, Math.max(190, label.length * 9.5 + 88));
  const sticker = art.stickerSet[chapterIndex % art.stickerSet.length];

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="top-fade" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0C090D" stop-opacity="0.56"/>
        <stop offset="100%" stop-color="#0C090D" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="bot-fade" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0C090D" stop-opacity="0"/>
        <stop offset="100%" stop-color="#0C090D" stop-opacity="0.72"/>
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="${width}" height="${Math.round(height * 0.18)}" fill="url(#top-fade)"/>
    <rect x="0" y="${Math.round(height * 0.68)}" width="${width}" height="${Math.round(height * 0.32)}" fill="url(#bot-fade)"/>

    <rect x="${barX}" y="42" width="${barW}" height="5" rx="2.5" fill="#FFFFFF" fill-opacity="0.28"/>
    <rect x="${barX}" y="42" width="${Math.round(barW * progressRatio)}" height="5" rx="2.5" fill="${art.secondaryAccent}"/>

    <rect x="${barX}" y="64" width="${pillW}" height="36" rx="18" fill="#0C090D" fill-opacity="0.62" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="1.2"/>
    <circle cx="${barX + 18}" cy="82" r="5" fill="${art.secondaryAccent}"/>
    <text x="${barX + 32}" y="87" fill="#FFFFFF" font-family="'${art.monoFont}',monospace" font-size="13" font-weight="700" letter-spacing="1">${String(chapterIndex + 1).padStart(2, "0")}/${String(totalChapters).padStart(2, "0")} · ${label}</text>
    ${
      authorName
        ? `<rect x="${barX}" y="110" width="${Math.min(barW, Math.max(120, authorName.length * 8.5 + 64))}" height="28" rx="14" fill="#0C090D" fill-opacity="0.56" stroke="#FFFFFF" stroke-opacity="0.2" stroke-width="1"/>
           <text x="${barX + 16}" y="128" fill="#F9C22E" font-family="'${art.monoFont}',monospace" font-size="11.5" font-weight="700" letter-spacing="0.8">FOTO · ${xmlEscape(authorName.slice(0, 22).toLocaleUpperCase("es"))}</text>`
        : ""
    }

    ${sticker ? `<g transform="translate(${width - barX - 66} 60) rotate(8)"><circle cx="32" cy="32" r="34" fill="#FFFFFF" fill-opacity="0.92"/><g transform="translate(4 4) scale(0.7)">${sticker.svgMarkup}</g></g>` : ""}
  </svg>`;
  return renderSvgToPng(svg, width);
}

function renderKineticCaptionPng(
  width: number,
  chunk: string,
  highlightWord: string | undefined,
  art: ArtDirection,
  chunkIndex: number,
  onLightCanvas: boolean,
): Buffer {
  const cardW = Math.round(width * 0.88);
  const cardH = 196;
  const maxChars = width > 900 ? 34 : 23;
  const lines = wrapText(chunk, maxChars, 2);
  const fontSize = Math.round((width > 900 ? 38 : 34) * (lines.length > 1 ? 0.95 : 1.06));
  const lineH = Math.round(fontSize * 1.24);
  const accent = chunkIndex % 2 === 0 ? art.secondaryAccent : art.primaryAccent;
  const tilt = chunkIndex % 2 === 0 ? -1.4 : 1.2;

  const ribbonFill = onLightCanvas ? "#FFFFFF" : "#0C090D";
  const ribbonText = onLightCanvas ? MEMENTO_PALETTE.ink : "#FFFFFF";
  const ribbonStroke = onLightCanvas ? MEMENTO_PALETTE.ink : accent;
  const highlightTextColor = onLightCanvas
    ? luminance(art.primaryAccent) > 0.62
      ? MEMENTO_PALETTE.pink
      : art.primaryAccent
    : MEMENTO_PALETTE.yellow;

  const normalizedHighlight = (highlightWord ?? "").toLowerCase().trim();
  const renderedLines = lines
    .map((line, lineIdx) => {
      const words = line.split(" ");
      const hasMatch = normalizedHighlight && line.toLowerCase().includes(normalizedHighlight);
      const y = lines.length === 1 ? 110 : 88 + lineIdx * lineH;
      if (hasMatch) {
        const idx = line.toLowerCase().indexOf(normalizedHighlight);
        const before = xmlEscape(line.slice(0, idx));
        const hit = xmlEscape(line.slice(idx, idx + normalizedHighlight.length));
        const after = xmlEscape(line.slice(idx + normalizedHighlight.length));
        return `<text x="${cardW / 2}" y="${y}" text-anchor="middle" fill="${ribbonText}" font-family="'${art.displayFont}','Bricolage Grotesque',sans-serif" font-size="${fontSize}" font-weight="700">${before}<tspan fill="${highlightTextColor}" font-style="italic">${hit}</tspan>${after}</text>`;
      }
      // Highlight the longest expressive word in the phrase when no explicit highlight matches
      const longest = words.reduce((best, w) => (w.replace(/[^a-zA-Záéíóúñ]/g, "").length > best.length ? w : best), "");
      const pos = longest.length >= 5 ? line.indexOf(longest) : -1;
      if (pos >= 0 && lineIdx === lines.length - 1) {
        const before = xmlEscape(line.slice(0, pos));
        const hit = xmlEscape(line.slice(pos, pos + longest.length));
        const after = xmlEscape(line.slice(pos + longest.length));
        return `<text x="${cardW / 2}" y="${y}" text-anchor="middle" fill="${ribbonText}" font-family="'${art.displayFont}','Bricolage Grotesque',sans-serif" font-size="${fontSize}" font-weight="700">${before}<tspan fill="${highlightTextColor}">${hit}</tspan>${after}</text>`;
      }
      return `<text x="${cardW / 2}" y="${y}" text-anchor="middle" fill="${ribbonText}" font-family="'${art.displayFont}','Bricolage Grotesque',sans-serif" font-size="${fontSize}" font-weight="700">${xmlEscape(line)}</text>`;
    })
    .join("");

  const boxH = lines.length > 1 ? 128 : 88;
  const boxY = lines.length > 1 ? 40 : 60;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${cardW}" height="${cardH}" viewBox="0 0 ${cardW} ${cardH}">
    <defs>
      <filter id="cap-shadow" x="-15%" y="-20%" width="130%" height="150%">
        <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#0C090D" flood-opacity="0.34"/>
      </filter>
    </defs>
    <g transform="rotate(${tilt} ${cardW / 2} ${cardH / 2})" filter="url(#cap-shadow)">
      <!-- Offset editorial color backing -->
      <rect x="22" y="${boxY + 7}" width="${cardW - 44}" height="${boxH}" rx="24" fill="${accent}"/>
      <!-- Main floating caption card -->
      <rect x="16" y="${boxY}" width="${cardW - 44}" height="${boxH}" rx="24" fill="${ribbonFill}" stroke="${ribbonStroke}" stroke-width="2.5"/>
      <!-- Tiny playful accent pill dot -->
      <circle cx="40" cy="${boxY + 22}" r="6" fill="${accent}"/>
      ${renderedLines}
    </g>
    <!-- Crisp official Memento brand pill -->
    <rect x="${cardW - 134}" y="${boxY - 14}" width="102" height="26" rx="13" fill="#FFFFFF" stroke="#0C090D" stroke-opacity="0.14" stroke-width="1.2"/>
    ${renderMementoMarkSvg(cardW - 124, boxY - 8, 14)}
    <text x="${cardW - 124 + Math.round(14 * MEMENTO_MARK_ASPECT) + 6}" y="${boxY + 3}" fill="#0C090D" font-family="'${art.bodyFont}','Plus Jakarta Sans',sans-serif" font-size="12" font-weight="700" letter-spacing="-0.2">memento</text>
  </svg>`;
  return renderSvgToPng(svg, cardW);
}

function renderHeadlineImpactPng(width: number, height: number, headline: string, art: ArtDirection): Buffer {
  const lines = wrapText(headline.toLocaleUpperCase("es"), 15, 2).map(xmlEscape);
  const fontSize = Math.round(width * (lines.length > 1 ? 0.095 : 0.11));
  const cy = Math.round(height * 0.48);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <filter id="hl-shadow" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="6" dy="8" stdDeviation="0" flood-color="#0C090D" flood-opacity="0.92"/>
      </filter>
    </defs>
    <g transform="rotate(-2.5 ${width / 2} ${cy})" filter="url(#hl-shadow)">
      <rect x="${Math.round(width * 0.08)}" y="${cy - fontSize - 16}" width="${Math.round(width * 0.84)}" height="${lines.length * Math.round(fontSize * 1.15) + 46}" rx="28" fill="${art.primaryAccent}" stroke="#0C090D" stroke-width="4"/>
      <text x="${width / 2}" y="${cy}" text-anchor="middle" fill="${inkOn(art.primaryAccent)}" font-family="'${art.displayFont}','Unbounded',sans-serif" font-size="${fontSize}" font-weight="800" letter-spacing="-1">
        ${lines.map((l, i) => `<tspan x="${width / 2}" dy="${i === 0 ? 0 : Math.round(fontSize * 1.12)}">${l}</tspan>`).join("")}
      </text>
    </g>
  </svg>`;
  return renderSvgToPng(svg, width);
}

function zoompanFilter(
  width: number,
  height: number,
  duration: number,
  fps: number,
  focus: { x: number; y: number } | undefined,
  zoomIn: boolean,
  grade: PlanDesign["grade"],
): string {
  const frames = Math.max(1, Math.round(duration * fps));
  const fx = focus ? Math.min(0.85, Math.max(0.15, focus.x)) : 0.5;
  const fy = focus ? Math.min(0.85, Math.max(0.15, focus.y)) : 0.42;
  const zExpr = zoomIn
    ? `1.0+(0.12*on/${frames})`
    : `1.12-(0.12*on/${frames})`;
  const gradeExpr =
    grade === "boost"
      ? ",eq=saturation=1.18:contrast=1.06"
      : grade === "muted"
        ? ",eq=saturation=0.82:contrast=0.96:brightness=0.02"
        : "";
  // Scale up to 2x first so zoompan is buttery smooth without pixel jitter
  return `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},zoompan=z='${zExpr}':x='iw*${fx.toFixed(2)}-(iw/zoom/2)':y='ih*${fy.toFixed(2)}-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}${gradeExpr},setsar=1,format=yuv420p`;
}

export async function renderVideoWithFfmpeg(input: FfmpegRenderInput): Promise<FfmpegRenderResult> {
  const fps = 30;
  const resolution = input.resolution ?? "hd";
  const { width, height } = viewportFor(input.design.orientation, resolution);
  const viewAspect = width / height;
  const art = resolveArtDirection(input.tone, input.design.artDirection);
  const timeline = layoutTimeline(input.moments, input.design, {
    hasTitle: Boolean(input.title.trim()),
    hasClosing: Boolean(input.closingText.trim()),
  });

  const workDir = await mkdtemp(join(tmpdir(), "memento-ffmpeg-"));
  const segmentPaths: string[] = [];
  const segmentDurations: number[] = [];
  const segmentTransitions: string[] = [];

  try {
    await input.onProgress?.(10, "Preparando lienzos tipográficos y escenas editoriales");

    let segIdx = 0;
    const nextSegPath = () => join(workDir, `seg-${String(segIdx++).padStart(3, "0")}.mp4`);

    // 1. Cold-open teaser shots synced to BPM
    if (timeline.teaser.length > 0) {
      for (const mediaId of timeline.teaser) {
        const asset = input.mediaById.get(mediaId);
        if (!asset) continue;
        const out = nextSegPath();
        const dur = Math.max(0.35, timeline.teaserShot);
        if (asset.kind === "photo") {
          const vf = zoompanFilter(width, height, dur, fps, asset.focus, segIdx % 2 === 0, input.design.grade);
          await runFfmpeg(["-loop", "1", "-t", dur.toFixed(3), "-i", asset.filePath, "-vf", vf, "-t", dur.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-an", out]);
        } else {
          await runFfmpeg(["-t", dur.toFixed(3), "-i", asset.filePath, "-vf", `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1,format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-an", out]);
        }
        segmentPaths.push(out);
        segmentDurations.push(dur);
        segmentTransitions.push("fade");
      }
    }

    // 2. Editorial Opening Title Card
    if (timeline.titleSeconds > 0) {
      const cover = input.mediaById.get(input.design.coverMediaId ?? "") ?? [...input.mediaById.values()][0];
      const introPng = renderIntroOverlayPng(width, height, input.title, art, input.moments.length, input.design.bpm);
      const introOverlayPath = join(workDir, "intro-overlay.png");
      await writeFile(introOverlayPath, introPng);
      const out = nextSegPath();
      const dur = timeline.titleSeconds;

      if (cover && cover.kind === "photo") {
        const bgFilter = zoompanFilter(width, height, dur, fps, cover.focus, true, "muted");
        await runFfmpeg([
          "-loop", "1", "-t", dur.toFixed(3), "-i", cover.filePath,
          "-loop", "1", "-t", dur.toFixed(3), "-i", introOverlayPath,
          "-filter_complex",
          `[0:v]${bgFilter}[bg];[1:v]format=rgba,fade=t=in:st=0.05:d=0.45:alpha=1[ov];[bg][ov]overlay=x=0:y='if(lt(t,0.45),28*(1-t/0.45),0)':shortest=1,format=yuv420p[v]`,
          "-map", "[v]", "-t", dur.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-an", out,
        ]);
      } else {
        await runFfmpeg([
          "-f", "lavfi", "-i", `color=c=#0C090D:s=${width}x${height}:r=${fps}:d=${dur.toFixed(3)}`,
          "-loop", "1", "-t", dur.toFixed(3), "-i", introOverlayPath,
          "-filter_complex", `[0:v][1:v]overlay=0:0:shortest=1,format=yuv420p[v]`,
          "-map", "[v]", "-t", dur.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-an", out,
        ]);
      }
      segmentPaths.push(out);
      segmentDurations.push(dur);
      segmentTransitions.push("fade");
    }

    // 3. Moment scenes with Editorial Polaroid framing, Full-bleed motion, and Kinetic Captions!
    const settingsById = new Map(input.design.moments.map((m) => [m.id, m]));
    const totalMoments = input.moments.length;

    for (let mIdx = 0; mIdx < totalMoments; mIdx += 1) {
      const moment = input.moments[mIdx]!;
      const settings = settingsById.get(moment.id);
      const momentDur = timeline.durations[mIdx] ?? 4;
      const assets = moment.mediaIds
        .map((id) => input.mediaById.get(id))
        .filter((item): item is FfmpegMediaAsset => Boolean(item));
      if (assets.length === 0) continue;

      const pct = Math.round(18 + (mIdx / Math.max(1, totalMoments)) * 58);
      await input.onProgress?.(pct, `Animando capítulo ${mIdx + 1} de ${totalMoments}: ${moment.title}`);

      const isBurst = settings?.layout === "burst" && assets.length >= 3;
      const eachDur = momentDur / assets.length;
      const chunks =
        settings?.textStyle === "none" || isBurst
          ? []
          : splitCaptionChunks(moment.narration, width > height ? 7 : 5);
      const highlightWord = art.captionHighlights[moment.id];
      const handwrittenNote = art.momentNotes[moment.id] || moment.headline || moment.title;

      for (let aIdx = 0; aIdx < assets.length; aIdx += 1) {
        const asset = assets[aIdx]!;
        const out = nextSegPath();
        const aspectMismatch =
          asset.kind === "photo" &&
          !isBurst &&
          asset.aspect !== undefined &&
          Math.abs(Math.log(asset.aspect / viewAspect)) > 0.34;
        const usePolaroidCard = aspectMismatch && input.design.orientation === "vertical";

        // Determine which caption chunks belong to this asset slice
        const sliceStart = aIdx * eachDur;
        const sliceEnd = (aIdx + 1) * eachDur;
        const showHeadline =
          aIdx === 0 && settings?.textStyle === "headline" && Boolean(moment.headline?.trim()) && eachDur >= 2.2;
        const headlineDur = showHeadline ? Math.min(1.6, eachDur * 0.42) : 0;

        const sliceInputs: string[] = [];
        const filterParts: string[] = [];
        let baseLabel = "base";

        if (usePolaroidCard) {
          const geom = polaroidGeometry(width, height, asset.aspect ?? 1.33);
          const backdropPng = renderPolaroidBackdropPng(
            width,
            height,
            geom,
            mIdx,
            totalMoments,
            moment.title,
            handwrittenNote,
            art,
            asset.authorName,
          );
          const backdropPath = join(workDir, `backdrop-${mIdx}-${aIdx}.png`);
          await writeFile(backdropPath, backdropPng);

          sliceInputs.push("-loop", "1", "-t", eachDur.toFixed(3), "-i", backdropPath);
          sliceInputs.push("-loop", "1", "-t", eachDur.toFixed(3), "-i", asset.filePath);

          const innerZoom = zoompanFilter(
            geom.photoW,
            geom.photoH,
            eachDur,
            fps,
            asset.focus,
            (mIdx + aIdx) % 2 === 0,
            input.design.grade,
          );
          filterParts.push(`[1:v]${innerZoom}[photo]`);
          filterParts.push(`[0:v][photo]overlay=x=${geom.photoX}:y=${geom.photoY}:shortest=1[base]`);
        } else {
          if (asset.kind === "photo") {
            sliceInputs.push("-loop", "1", "-t", eachDur.toFixed(3), "-i", asset.filePath);
            const zp = zoompanFilter(width, height, eachDur, fps, asset.focus, (mIdx + aIdx) % 2 === 0, input.design.grade);
            filterParts.push(`[0:v]${zp}[media]`);
          } else {
            sliceInputs.push("-t", eachDur.toFixed(3), "-i", asset.filePath);
            filterParts.push(
              `[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1,format=yuv420p[media]`,
            );
          }

          if (!isBurst) {
            const hudPng = renderFullBleedHudPng(width, height, mIdx, totalMoments, moment.title, art, asset.authorName);
            const hudPath = join(workDir, `hud-${mIdx}-${aIdx}.png`);
            await writeFile(hudPath, hudPng);
            sliceInputs.push("-loop", "1", "-t", eachDur.toFixed(3), "-i", hudPath);
            filterParts.push(`[media][1:v]overlay=0:0:shortest=1[base]`);
          } else {
            baseLabel = "media";
          }
        }

        let currentInputCount = sliceInputs.length / 2;
        if (!usePolaroidCard && asset.kind === "video") {
          // Video input had 3 args (-t dur -i file), hud had 5 args (-loop 1 -t dur -i file)
          currentInputCount = isBurst ? 1 : 2;
        } else {
          currentInputCount = isBurst ? 1 : 2;
        }

        let currentLabel = baseLabel;

        // Optional Headline impact card at the start of the moment
        if (showHeadline && moment.headline) {
          const hlPng = renderHeadlineImpactPng(width, height, moment.headline, art);
          const hlPath = join(workDir, `hl-${mIdx}-${aIdx}.png`);
          await writeFile(hlPath, hlPng);
          sliceInputs.push("-loop", "1", "-t", eachDur.toFixed(3), "-i", hlPath);
          const idx = currentInputCount++;
          const next = `v_hl`;
          filterParts.push(
            `[${idx}:v]format=rgba,fade=t=in:st=0.05:d=0.22:alpha=1,fade=t=out:st=${Math.max(0.3, headlineDur - 0.25).toFixed(2)}:d=0.22:alpha=1[hl_f]`,
          );
          filterParts.push(
            `[${currentLabel}][hl_f]overlay=x=0:y='if(lt(t,0.22),36*(1-t/0.22),0)':enable='between(t,0.05,${headlineDur.toFixed(2)})'[${next}]`,
          );
          currentLabel = next;
        }

        // Kinetic chunked captions synced cleanly inside this slice
        if (chunks.length > 0) {
          const captionWindowStart = headlineDur + 0.15;
          const totalCapDur = Math.max(0.8, momentDur - captionWindowStart - 0.15);
          const chunkDur = totalCapDur / chunks.length;
          const capX = Math.round((width - Math.round(width * 0.88)) / 2);
          const capY = usePolaroidCard ? Math.round(height * 0.72) : Math.round(height * 0.75);

          for (let cIdx = 0; cIdx < chunks.length; cIdx += 1) {
            const absStart = captionWindowStart + cIdx * chunkDur;
            const absEnd = absStart + chunkDur - 0.06;
            const localStart = Math.max(0.08, absStart - sliceStart);
            const localEnd = Math.min(eachDur - 0.05, absEnd - sliceStart);
            if (localEnd - localStart < 0.35) continue;

            const capPng = renderKineticCaptionPng(
              width,
              chunks[cIdx]!,
              highlightWord,
              art,
              cIdx,
              usePolaroidCard && art.style !== "film35mm",
            );
            const capPath = join(workDir, `cap-${mIdx}-${aIdx}-${cIdx}.png`);
            await writeFile(capPath, capPng);
            sliceInputs.push("-loop", "1", "-t", eachDur.toFixed(3), "-i", capPath);
            const idx = currentInputCount++;
            const next = `v_c${cIdx}`;
            filterParts.push(
              `[${idx}:v]format=rgba,fade=t=in:st=${localStart.toFixed(2)}:d=0.18:alpha=1,fade=t=out:st=${Math.max(localStart + 0.18, localEnd - 0.16).toFixed(2)}:d=0.16:alpha=1[c${cIdx}_f]`,
            );
            filterParts.push(
              `[${currentLabel}][c${cIdx}_f]overlay=x=${capX}:y='${capY}+if(lt(t-${localStart.toFixed(2)},0.20),24*(1-(t-${localStart.toFixed(2)})/0.20),0)':enable='between(t,${localStart.toFixed(2)},${localEnd.toFixed(2)})'[${next}]`,
            );
            currentLabel = next;
          }
        }

        filterParts.push(`[${currentLabel}]format=yuv420p[vout]`);
        await runFfmpeg([
          ...sliceInputs,
          "-filter_complex",
          filterParts.join(";"),
          "-map",
          "[vout]",
          "-t",
          eachDur.toFixed(3),
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "21",
          "-an",
          out,
        ]);

        segmentPaths.push(out);
        segmentDurations.push(eachDur);
        segmentTransitions.push(aIdx === 0 ? xfadeName(settings?.transition) : isBurst ? "fade" : "fade");
      }
    }

    // 4. Editorial Closing Card
    if (timeline.outroSeconds > 0) {
      const cover = input.mediaById.get(input.design.coverMediaId ?? "") ?? [...input.mediaById.values()].at(-1);
      const outroPng = renderOutroOverlayPng(width, height, input.title, input.closingText, art, totalMoments);
      const outroPath = join(workDir, "outro-overlay.png");
      await writeFile(outroPath, outroPng);
      const out = nextSegPath();
      const dur = timeline.outroSeconds;

      if (cover && cover.kind === "photo") {
        const bgFilter = zoompanFilter(width, height, dur, fps, cover.focus, false, "muted");
        await runFfmpeg([
          "-loop", "1", "-t", dur.toFixed(3), "-i", cover.filePath,
          "-loop", "1", "-t", dur.toFixed(3), "-i", outroPath,
          "-filter_complex",
          `[0:v]${bgFilter}[bg];[1:v]format=rgba,fade=t=in:st=0.05:d=0.4:alpha=1[ov];[bg][ov]overlay=0:0:shortest=1,fade=t=out:st=${Math.max(0.2, dur - 0.5).toFixed(2)}:d=0.5,format=yuv420p[v]`,
          "-map", "[v]", "-t", dur.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-an", out,
        ]);
      } else {
        await runFfmpeg([
          "-f", "lavfi", "-i", `color=c=#0C090D:s=${width}x${height}:r=${fps}:d=${dur.toFixed(3)}`,
          "-loop", "1", "-t", dur.toFixed(3), "-i", outroPath,
          "-filter_complex", `[0:v][1:v]overlay=0:0:shortest=1,format=yuv420p[v]`,
          "-map", "[v]", "-t", dur.toFixed(3), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-an", out,
        ]);
      }
      segmentPaths.push(out);
      segmentDurations.push(dur);
      segmentTransitions.push("fade");
    }

    if (segmentPaths.length === 0) throw new Error("No se pudieron construir escenas para el video");

    await input.onProgress?.(82, "Uniendo transiciones cinematográficas y sincronizando audio");

    // 5. Stitch all segments smoothly with xfade!
    const videoOnlyPath = join(workDir, "video-stitched.mp4");
    let finalDuration = segmentDurations[0]!;

    if (segmentPaths.length === 1) {
      await runFfmpeg(["-i", segmentPaths[0]!, "-c", "copy", videoOnlyPath]);
    } else {
      const inputs: string[] = [];
      for (const path of segmentPaths) inputs.push("-i", path);
      const filters: string[] = [];
      for (let i = 0; i < segmentPaths.length; i += 1) {
        filters.push(`[${i}:v]fps=${fps},settb=1/15360,setpts=PTS-STARTPTS,format=yuv420p[s${i}]`);
      }
      let prev = "s0";
      let offset = segmentDurations[0]!;

      for (let i = 1; i < segmentPaths.length; i += 1) {
        const prevDur = segmentDurations[i - 1]!;
        const curDur = segmentDurations[i]!;
        const xfadeDur = Math.min(0.42, prevDur * 0.35, curDur * 0.35);
        const startAt = Math.max(0.05, offset - xfadeDur);
        const trans = segmentTransitions[i] ?? "fade";
        const outLabel = i === segmentPaths.length - 1 ? "vfinal" : `vx${i}`;
        filters.push(`[${prev}][s${i}]xfade=transition=${trans}:duration=${xfadeDur.toFixed(3)}:offset=${startAt.toFixed(3)}[${outLabel}]`);
        prev = outLabel;
        offset = startAt + curDur;
      }
      finalDuration = offset;
      await runFfmpeg([
        ...inputs,
        "-filter_complex",
        filters.join(";"),
        "-map",
        "[vfinal]",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        videoOnlyPath,
      ]);
    }

    // 6. Audio Mixing (Soundtrack + Voiceover with Auto-Ducking!)
    await input.onProgress?.(92, "Mezclando banda sonora y narración en voz");
    const finalPath = join(workDir, "final.mp4");
    const voiceovers = input.voiceovers ?? [];
    const hasMusic = Boolean(input.musicPath);
    const hasVoice = voiceovers.length > 0;

    if (!hasMusic && !hasVoice) {
      const mp4Bytes = await readFile(videoOnlyPath);
      return { mp4Bytes, totalSeconds: Math.round(finalDuration * 10) / 10, width, height };
    }

    const audioInputs: string[] = ["-i", videoOnlyPath];
    const audioFilters: string[] = [];
    let nextAudioIdx = 1;
    let musicIdx: number | null = null;

    if (hasMusic && input.musicPath) {
      audioInputs.push("-stream_loop", "-1", "-i", input.musicPath);
      musicIdx = nextAudioIdx++;
    }

    const voiceLabels: string[] = [];
    const momentStartById = new Map(input.moments.map((m, idx) => [m.id, timeline.starts[idx] ?? 0]));
    for (const vo of voiceovers) {
      const startSec = (momentStartById.get(vo.momentId) ?? 0) + 0.2;
      if (startSec >= finalDuration - 0.5) continue;
      audioInputs.push("-i", vo.filePath);
      const idx = nextAudioIdx++;
      const delayMs = Math.round(startSec * 1000);
      const label = `vo${idx}`;
      audioFilters.push(`[${idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=1.15,adelay=${delayMs}|${delayMs}[${label}]`);
      voiceLabels.push(`[${label}]`);
    }

    const baseMusicVol = hasVoice ? Math.min(0.24, input.musicVolume ?? 0.35) : (input.musicVolume ?? 0.38);
    const fadeOutStart = Math.max(0.2, finalDuration - 1.4);

    if (musicIdx !== null && voiceLabels.length > 0) {
      audioFilters.push(
        `[${musicIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${finalDuration.toFixed(3)},volume=${baseMusicVol.toFixed(2)},afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=1.4[mus]`,
      );
      audioFilters.push(
        `${voiceLabels.join("")}amix=inputs=${voiceLabels.length}:duration=longest:normalize=0[voices]`,
      );
      audioFilters.push(
        `[mus][voices]amix=inputs=2:duration=first:normalize=0,atrim=0:${finalDuration.toFixed(3)}[aout]`,
      );
    } else if (musicIdx !== null) {
      audioFilters.push(
        `[${musicIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,atrim=0:${finalDuration.toFixed(3)},volume=${baseMusicVol.toFixed(2)},afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=1.4[aout]`,
      );
    } else {
      audioFilters.push(
        `${voiceLabels.join("")}amix=inputs=${voiceLabels.length}:duration=longest:normalize=0,atrim=0:${finalDuration.toFixed(3)}[aout]`,
      );
    }

    await runFfmpeg([
      ...audioInputs,
      "-filter_complex",
      audioFilters.join(";"),
      "-map",
      "0:v",
      "-map",
      "[aout]",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-shortest",
      "-movflags",
      "+faststart",
      finalPath,
    ]);

    const mp4Bytes = await readFile(finalPath);
    await input.onProgress?.(100, "Video editorial terminado sin marcas de agua");
    return { mp4Bytes, totalSeconds: Math.round(finalDuration * 10) / 10, width, height };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
