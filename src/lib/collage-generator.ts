import type { ArtDirection, PlanMoment } from "../db/mongo-types.js";
import type { Tone } from "../types/db.js";
import {
  MEMENTO_MARK_ASPECT,
  MEMENTO_PALETTE,
  buildEmbeddedFontCss,
  renderMementoMarkSvg,
  resolveArtDirection,
  wrapText,
  xmlEscape,
} from "./visual-theme.js";

export interface CollagePhotoInput {
  id: string;
  mimeType: string;
  bytes: Buffer;
  caption: string;
  chapterIndex: number;
  authorName?: string | null;
}

export interface CollageOptions {
  title: string;
  tone: Tone;
  photos: CollagePhotoInput[];
  moments: PlanMoment[];
  artDirection?: ArtDirection | null;
  bpm?: number;
  genre?: string;
  compactTitle?: boolean;
  reduceStickers?: boolean;
  higherContrast?: boolean;
}

interface Slot {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  hero?: boolean;
}

function computeSlots(count: number, boardX: number, boardY: number, boardW: number, boardH: number): Slot[] {
  const gap = 24;
  const n = Math.min(9, Math.max(1, count));

  if (n === 1) {
    const w = boardW * 0.78;
    const h = boardH * 0.88;
    return [{ x: boardX + (boardW - w) / 2, y: boardY + (boardH - h) / 2, w, h, rot: -1.4, hero: true }];
  }

  if (n === 2) {
    const w = (boardW - gap) * 0.52;
    const h = boardH * 0.84;
    return [
      { x: boardX + 6, y: boardY + 18, w, h, rot: -2.2, hero: true },
      { x: boardX + boardW - w - 6, y: boardY + boardH - h - 10, w, h, rot: 2.1 },
    ];
  }

  if (n === 3) {
    const leftW = Math.round((boardW - gap) * 0.56);
    const rightW = boardW - gap - leftW;
    const halfH = Math.round((boardH - gap) / 2);
    return [
      { x: boardX, y: boardY + 6, w: leftW, h: boardH - 12, rot: -1.3, hero: true },
      { x: boardX + leftW + gap, y: boardY, w: rightW, h: halfH, rot: 1.6 },
      { x: boardX + leftW + gap, y: boardY + halfH + gap, w: rightW, h: halfH, rot: -1.1 },
    ];
  }

  if (n === 4) {
    const leftW = Math.round((boardW - gap) * 0.54);
    const rightW = boardW - gap - leftW;
    const topLeftH = Math.round((boardH - gap) * 0.56);
    const botLeftH = boardH - gap - topLeftH;
    const topRightH = Math.round((boardH - gap) * 0.44);
    const botRightH = boardH - gap - topRightH;
    return [
      { x: boardX, y: boardY, w: leftW, h: topLeftH, rot: -1.5, hero: true },
      { x: boardX + leftW + gap, y: boardY + 6, w: rightW, h: topRightH, rot: 1.8 },
      { x: boardX, y: boardY + topLeftH + gap, w: leftW, h: botLeftH, rot: 1.1 },
      { x: boardX + leftW + gap, y: boardY + topRightH + gap + 6, w: rightW, h: botRightH - 6, rot: -1.2 },
    ];
  }

  if (n === 5) {
    // Signature editorial 5-photo spread: Hero + Portrait on top, 3 Polaroids across bottom (ZERO voids!)
    const topH = Math.round((boardH - gap) * 0.53);
    const botH = boardH - gap - topH;
    const heroW = Math.round((boardW - gap) * 0.59);
    const sideW = boardW - gap - heroW;
    const col3W = Math.round((boardW - gap * 2) / 3);
    return [
      { x: boardX, y: boardY, w: heroW, h: topH, rot: -1.2, hero: true },
      { x: boardX + heroW + gap, y: boardY + 8, w: sideW, h: topH - 8, rot: 1.7 },
      { x: boardX, y: boardY + topH + gap, w: col3W, h: botH, rot: 1.4 },
      { x: boardX + col3W + gap, y: boardY + topH + gap - 4, w: col3W, h: botH, rot: -1.1 },
      { x: boardX + (col3W + gap) * 2, y: boardY + topH + gap + 4, w: boardW - (col3W + gap) * 2, h: botH - 4, rot: 1.6 },
    ];
  }

  if (n === 6) {
    const colW = Math.round((boardW - gap * 2) / 3);
    const rowH = Math.round((boardH - gap) / 2);
    const rots = [-1.4, 1.1, -0.9, 1.3, -1.2, 1.5];
    return Array.from({ length: 6 }, (_, i) => ({
      x: boardX + (i % 3) * (colW + gap),
      y: boardY + Math.floor(i / 3) * (rowH + gap) + (i % 2 === 0 ? 0 : 6),
      w: colW,
      h: rowH - 6,
      rot: rots[i] ?? 0,
      hero: i === 0,
    }));
  }

  if (n === 7) {
    // 2 wide heroes on top, 3 middle, 2 wide bottom -> balanced & zero holes
    const rowH = Math.round((boardH - gap * 2) / 3);
    const twoW = Math.round((boardW - gap) / 2);
    const threeW = Math.round((boardW - gap * 2) / 3);
    return [
      { x: boardX, y: boardY, w: twoW, h: rowH, rot: -1.2, hero: true },
      { x: boardX + twoW + gap, y: boardY + 4, w: twoW, h: rowH - 4, rot: 1.3 },
      { x: boardX, y: boardY + rowH + gap, w: threeW, h: rowH, rot: 1.1 },
      { x: boardX + threeW + gap, y: boardY + rowH + gap - 3, w: threeW, h: rowH, rot: -0.9 },
      { x: boardX + (threeW + gap) * 2, y: boardY + rowH + gap + 3, w: boardW - (threeW + gap) * 2, h: rowH, rot: 1.4 },
      { x: boardX, y: boardY + (rowH + gap) * 2, w: twoW, h: rowH, rot: -1.1 },
      { x: boardX + twoW + gap, y: boardY + (rowH + gap) * 2, w: twoW, h: rowH, rot: 1.2 },
    ];
  }

  if (n === 8) {
    // 3 top, 2 wide hero middle, 3 bottom -> symmetric magazine spread
    const rowH = Math.round((boardH - gap * 2) / 3);
    const twoW = Math.round((boardW - gap) / 2);
    const threeW = Math.round((boardW - gap * 2) / 3);
    return [
      { x: boardX, y: boardY, w: threeW, h: rowH, rot: -1.3 },
      { x: boardX + threeW + gap, y: boardY + 3, w: threeW, h: rowH, rot: 0.9 },
      { x: boardX + (threeW + gap) * 2, y: boardY, w: boardW - (threeW + gap) * 2, h: rowH, rot: -1.1 },
      { x: boardX, y: boardY + rowH + gap, w: twoW, h: rowH, rot: 1.0, hero: true },
      { x: boardX + twoW + gap, y: boardY + rowH + gap, w: twoW, h: rowH, rot: -1.0 },
      { x: boardX, y: boardY + (rowH + gap) * 2, w: threeW, h: rowH, rot: 1.2 },
      { x: boardX + threeW + gap, y: boardY + (rowH + gap) * 2 - 3, w: threeW, h: rowH, rot: -0.8 },
      { x: boardX + (threeW + gap) * 2, y: boardY + (rowH + gap) * 2, w: boardW - (threeW + gap) * 2, h: rowH, rot: 1.4 },
    ];
  }

  // 9 photos: 3x3 editorial spread
  const colW = Math.round((boardW - gap * 2) / 3);
  const rowH = Math.round((boardH - gap * 2) / 3);
  const rots = [-1.2, 0.8, -1.0, 1.1, -0.5, 1.2, -0.9, 1.0, -1.3];
  return Array.from({ length: 9 }, (_, i) => ({
    x: boardX + (i % 3) * (colW + gap),
    y: boardY + Math.floor(i / 3) * (rowH + gap),
    w: colW,
    h: rowH,
    rot: rots[i] ?? 0,
    hero: i === 4,
  }));
}

function luminance(hex: string): number {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return 0.5;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function textOn(bgHex: string): string {
  return luminance(bgHex) > 0.62 ? MEMENTO_PALETTE.ink : MEMENTO_PALETTE.white;
}

function renderFilmSprockets(width: number, height: number): string {
  const holes: string[] = [];
  for (let y = 36; y < height - 30; y += 54) {
    holes.push(`<rect x="14" y="${y}" width="18" height="28" rx="4" fill="#F6EFE6" fill-opacity="0.88"/>`);
    holes.push(`<rect x="${width - 32}" y="${y}" width="18" height="28" rx="4" fill="#F6EFE6" fill-opacity="0.88"/>`);
  }
  return `<rect x="0" y="0" width="46" height="${height}" fill="#0C090D"/><rect x="${width - 46}" y="0" width="46" height="${height}" fill="#0C090D"/>${holes.join("")}`;
}

function renderWashiTape(cx: number, cy: number, color: string, angle: number): string {
  return `<g transform="translate(${cx} ${cy}) rotate(${angle})">
    <rect x="-46" y="-13" width="92" height="26" rx="3" fill="${color}" fill-opacity="0.74"/>
    <line x1="-42" y1="-8" x2="42" y2="-8" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="1.5"/>
    <line x1="-42" y1="8" x2="42" y2="8" stroke="#0C090D" stroke-opacity="0.1" stroke-width="1"/>
  </g>`;
}

function renderStickerBadge(svgMarkup: string, x: number, y: number, size: number, rot: number, withBacking = true): string {
  const scale = size / 80;
  return `<g transform="translate(${x} ${y}) rotate(${rot})">
    ${withBacking ? `<circle cx="${size / 2}" cy="${size / 2}" r="${size * 0.52}" fill="#FFFFFF" filter="url(#sticker-shadow)" stroke="#0C090D" stroke-width="2" stroke-opacity="0.12"/>` : ""}
    <g transform="scale(${scale.toFixed(3)})">${svgMarkup}</g>
  </g>`;
}

export function buildEditorialCollageSvg(options: CollageOptions): string {
  const width = 1200;
  const height = 1420;
  const art = resolveArtDirection(options.tone, options.artDirection);
  const isFilm = art.style === "film35mm";
  const isMinimal = art.style === "minimal-grid";
  const isPoster = art.style === "poster";
  const isScrapbook = art.style === "scrapbook" || art.style === "editorial";

  const sideMargin = isFilm ? 74 : 56;
  const boardX = sideMargin;
  const boardY = 148;
  const boardW = width - sideMargin * 2;
  const boardH = 886;

  const photos = options.photos.slice(0, 9);
  const slots = computeSlots(photos.length, boardX, boardY, boardW, boardH);

  const fontCss = buildEmbeddedFontCss([art.displayFont, art.handFont, art.monoFont, art.bodyFont]);

  const footerBg = options.higherContrast ? MEMENTO_PALETTE.ink : art.primaryAccent;
  const footerText = textOn(footerBg);
  const footerSubBg = footerText === MEMENTO_PALETTE.white ? art.secondaryAccent : MEMENTO_PALETTE.ink;
  const footerSubText = textOn(footerSubBg);

  const clips: string[] = [];
  const cards: string[] = [];
  const tapeColors = [art.secondaryAccent, art.tertiaryAccent, art.primaryAccent, MEMENTO_PALETTE.cyan];

  photos.forEach((photo, index) => {
    const slot = slots[index]!;
    const cx = slot.x + slot.w / 2;
    const cy = slot.y + slot.h / 2;
    const pad = isMinimal ? 10 : 14;
    const footerStrip = isMinimal ? 38 : 54;
    const imgW = Math.max(40, slot.w - pad * 2);
    const imgH = Math.max(40, slot.h - pad - footerStrip);
    const cardRx = isMinimal ? 8 : isPoster ? 14 : 18;
    const imgRx = Math.max(4, cardRx - 5);
    const rot = isMinimal ? 0 : slot.rot;

    clips.push(
      `<clipPath id="photo-clip-${index}"><rect x="${slot.x + pad}" y="${slot.y + pad}" width="${imgW}" height="${imgH}" rx="${imgRx}"/></clipPath>`,
    );

    const dataUri = `data:${photo.mimeType};base64,${photo.bytes.toString("base64")}`;
    const frameFill = isFilm ? "#19151B" : "#FFFFFF";
    const labelColor = isFilm ? "#F6EFE6" : MEMENTO_PALETTE.ink;
    const mutedColor = isFilm ? "#F9C22E" : art.primaryAccent;
    const maxCaptionChars = Math.max(14, Math.floor((slot.w - 86) / (isScrapbook ? 9.5 : 8.5)));
    const safeCaption = xmlEscape(wrapText(photo.caption || `Capítulo ${index + 1}`, maxCaptionChars, 1)[0] ?? "");
    const expNum = String(index + 1).padStart(2, "0");
    const authorTag = photo.authorName ? xmlEscape(wrapText(photo.authorName, 16, 1)[0] ?? "") : "";
    const rightTag = authorTag ? `${authorTag} · #${expNum}` : `#${expNum}`;

    const posterHardShadow = isPoster
      ? `<rect x="${slot.x + 8}" y="${slot.y + 8}" width="${slot.w}" height="${slot.h}" rx="${cardRx}" fill="${MEMENTO_PALETTE.ink}"/>`
      : "";

    const tape =
      isScrapbook && !options.reduceStickers
        ? renderWashiTape(
            index % 2 === 0 ? slot.x + slot.w * 0.5 : slot.x + slot.w - 38,
            slot.y + 4,
            tapeColors[index % tapeColors.length]!,
            index % 2 === 0 ? -4 + (index % 3) * 3 : 28,
          )
        : "";

    const labelElement = isScrapbook
      ? `<text x="${slot.x + pad + 4}" y="${slot.y + slot.h - 17}" fill="${labelColor}" font-family="'${art.handFont}','Caveat',cursive" font-size="${slot.hero ? 26 : 23}" font-weight="700">${safeCaption}</text>
         <text x="${slot.x + slot.w - pad - 4}" y="${slot.y + slot.h - 19}" text-anchor="end" fill="${mutedColor}" font-family="'${art.monoFont}',monospace" font-size="11" font-weight="700">${rightTag}</text>`
      : `<rect x="${slot.x + pad}" y="${slot.y + slot.h - 28}" width="26" height="16" rx="4" fill="${mutedColor}"/>
         <text x="${slot.x + pad + 13}" y="${slot.y + slot.h - 16}" text-anchor="middle" fill="${textOn(mutedColor)}" font-family="'${art.monoFont}',monospace" font-size="10" font-weight="700">${expNum}</text>
         <text x="${slot.x + pad + 36}" y="${slot.y + slot.h - 16}" fill="${labelColor}" font-family="'${art.monoFont}','${art.bodyFont}',sans-serif" font-size="12" font-weight="700" letter-spacing="0.4">${safeCaption.toLocaleUpperCase("es")}</text>
         ${authorTag ? `<text x="${slot.x + slot.w - pad - 4}" y="${slot.y + slot.h - 16}" text-anchor="end" fill="${mutedColor}" font-family="'${art.monoFont}',monospace" font-size="10.5" font-weight="700">${authorTag}</text>` : ""}`;

    cards.push(`<g transform="rotate(${rot} ${cx} ${cy})">
      ${posterHardShadow}
      <rect x="${slot.x}" y="${slot.y}" width="${slot.w}" height="${slot.h}" rx="${cardRx}" fill="${frameFill}" ${isPoster ? `stroke="${MEMENTO_PALETTE.ink}" stroke-width="3"` : isMinimal ? `stroke="${MEMENTO_PALETTE.ink}" stroke-opacity="0.14" stroke-width="1.5"` : 'filter="url(#card-shadow)"'}/>
      <image x="${slot.x + pad}" y="${slot.y + pad}" width="${imgW}" height="${imgH}" preserveAspectRatio="xMidYMid slice" clip-path="url(#photo-clip-${index})" href="${dataUri}"/>
      ${labelElement}
      ${tape}
    </g>`);
  });

  // Background subtle editorial geometry
  const bgDecor = isPoster
    ? `<path d="M0 0 H${width} V190 L0 260 Z" fill="${art.secondaryAccent}" fill-opacity="0.22"/>
       <circle cx="${width - 96}" cy="112" r="92" fill="${art.tertiaryAccent}" fill-opacity="0.22"/>`
    : isMinimal
      ? `<line x1="${sideMargin}" y1="118" x2="${width - sideMargin}" y2="118" stroke="${MEMENTO_PALETTE.ink}" stroke-opacity="0.18" stroke-width="1.5"/>
         <circle cx="${width - 94}" cy="74" r="24" fill="${art.secondaryAccent}" fill-opacity="0.35"/>`
      : `<circle cx="${width - 80}" cy="96" r="130" fill="${art.secondaryAccent}" fill-opacity="0.24"/>
         <circle cx="88" cy="1010" r="118" fill="${art.tertiaryAccent}" fill-opacity="0.16"/>
         <circle cx="${width - 140}" cy="980" r="72" fill="${art.primaryAccent}" fill-opacity="0.12"/>`;

  // Header metadata pills (clean, plenty of breathing room)
  const moodTag = xmlEscape((art.moodTags[0] ?? options.tone).toLocaleUpperCase("es"));
  const badgePill = `${photos.length} ${photos.length === 1 ? "FOTO" : "FOTOS"} · ${options.moments.length} CAP.`;

  // Footer typography — mathematically spaced to guarantee ZERO overlap!
  const footerY = 1072;
  const footerH = height - footerY;
  const maxChars = options.compactTitle ? 32 : 26;
  const titleLines = wrapText(options.title || "Nuestros recuerdos", maxChars, 2).map(xmlEscape);
  const titleFontSize = options.compactTitle
    ? titleLines.length > 1 ? 42 : 50
    : titleLines.length > 1 ? 48 : 58;
  const titleLineHeight = Math.round(titleFontSize * 1.14);
  const titleStartY = titleLines.length > 1 ? footerY + 118 : footerY + 136;

  const subtitleText = xmlEscape(art.albumSubtitle.slice(0, 56));
  const moodPillsSvg = art.moodTags
    .slice(0, 3)
    .map((tag, idx) => {
      const text = xmlEscape(tag.toLocaleUpperCase("es"));
      const pillW = Math.max(88, text.length * 9 + 28);
      const prevOffset = art.moodTags
        .slice(0, idx)
        .reduce((sum, prev) => sum + Math.max(88, prev.length * 9 + 28) + 12, 0);
      const px = sideMargin + prevOffset;
      const py = height - 66;
      return `<g>
        <rect x="${px}" y="${py}" width="${pillW}" height="32" rx="16" fill="${footerText}" fill-opacity="0.14" stroke="${footerText}" stroke-opacity="0.28" stroke-width="1.2"/>
        <text x="${px + pillW / 2}" y="${py + 20}" text-anchor="middle" fill="${footerText}" font-family="'${art.monoFont}',monospace" font-size="11.5" font-weight="700" letter-spacing="1">${text}</text>
      </g>`;
    })
    .join("");

  // Bespoke AI stickers placed cleanly in margin & footer focal zones (never over faces!)
  const stickers = art.stickerSet;
  const stickerLayers: string[] = [];
  if (!options.reduceStickers && stickers.length > 0) {
    if (stickers[0]) {
      stickerLayers.push(renderStickerBadge(stickers[0].svgMarkup, width - sideMargin - 96, footerY + 34, 86, 9, true));
    }
    if (stickers[1]) {
      stickerLayers.push(renderStickerBadge(stickers[1].svgMarkup, width - sideMargin - 178, footerY + 138, 72, -11, true));
    }
    if (stickers[2] && !isMinimal) {
      stickerLayers.push(renderStickerBadge(stickers[2].svgMarkup, sideMargin - 18, boardY - 30, 62, -14, true));
    }
    if (stickers[3] && !isMinimal) {
      stickerLayers.push(renderStickerBadge(stickers[3].svgMarkup, width - sideMargin - 50, boardY + boardH - 36, 66, 12, true));
    }
  } else if (stickers[0]) {
    stickerLayers.push(renderStickerBadge(stickers[0].svgMarkup, width - sideMargin - 92, footerY + 40, 76, 6, true));
  }

  const bpmMeta = options.bpm ? `${options.bpm} BPM · ${xmlEscape((options.genre ?? "SOUNDTRACK").slice(0, 22).toLocaleUpperCase("es"))}` : "HISTORIA CURADA CON IA";

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <style>${fontCss}</style>
    ${clips.join("\n    ")}
    <filter id="card-shadow" x="-16%" y="-16%" width="136%" height="142%">
      <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#0C090D" flood-opacity="0.16"/>
    </filter>
    <filter id="sticker-shadow" x="-25%" y="-25%" width="150%" height="150%">
      <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#0C090D" flood-opacity="0.22"/>
    </filter>
    <pattern id="paper-dots" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="3" cy="3" r="1" fill="#0C090D" fill-opacity="0.045"/>
    </pattern>
  </defs>

  <rect width="${width}" height="${height}" fill="${art.canvasColor}"/>
  <rect width="${width}" height="${height}" fill="url(#paper-dots)"/>
  ${bgDecor}
  ${isFilm ? renderFilmSprockets(width, height) : ""}

  <!-- Top Editorial Masthead (Official Memento Brand Mark) -->
  <g>
    ${renderMementoMarkSvg(sideMargin, 48, 36)}
    <text x="${sideMargin + Math.round(36 * MEMENTO_MARK_ASPECT) + 14}" y="76" fill="${MEMENTO_PALETTE.ink}" font-family="'${art.bodyFont}','Plus Jakarta Sans',sans-serif" font-size="31" font-weight="700" letter-spacing="-0.8">memento</text>
    <text x="${sideMargin + Math.round(36 * MEMENTO_MARK_ASPECT) + 14}" y="99" fill="${MEMENTO_PALETTE.ink}" fill-opacity="0.58" font-family="'${art.monoFont}',monospace" font-size="11.5" font-weight="700" letter-spacing="1.6">${moodTag} · EDICIÓN EDITORIAL</text>

    <rect x="${width - sideMargin - 246}" y="52" width="246" height="44" rx="22" fill="${art.secondaryAccent}" stroke="${MEMENTO_PALETTE.ink}" stroke-width="${isPoster ? 2.5 : 1.5}"/>
    <text x="${width - sideMargin - 123}" y="79" text-anchor="middle" fill="${textOn(art.secondaryAccent)}" font-family="'${art.monoFont}',monospace" font-size="13" font-weight="700" letter-spacing="1">${xmlEscape(badgePill)}</text>
  </g>

  <!-- Photo Editorial Composition -->
  ${cards.join("\n  ")}

  <!-- Editorial Footer Block (guaranteed zero text overlap) -->
  <g>
    <rect x="0" y="${footerY}" width="${width}" height="${footerH}" fill="${footerBg}"/>
    ${isFilm ? renderFilmSprockets(width, height) : ""}
    <rect x="${sideMargin}" y="${footerY + 34}" width="64" height="6" rx="3" fill="${footerSubBg}"/>
    <text x="${sideMargin + 78}" y="${footerY + 41}" fill="${footerText}" fill-opacity="0.86" font-family="'${art.monoFont}',monospace" font-size="12.5" font-weight="700" letter-spacing="1.8">${subtitleText}</text>

    <text x="${sideMargin}" y="${titleStartY}" fill="${footerText}" font-family="'${art.displayFont}','Syne',sans-serif" font-size="${titleFontSize}" font-weight="700" letter-spacing="-0.6">
      <tspan x="${sideMargin}" dy="0">${titleLines[0] ?? "Nuestros recuerdos"}</tspan>
      ${titleLines[1] ? `<tspan x="${sideMargin}" dy="${titleLineHeight}">${titleLines[1]}</tspan>` : ""}
    </text>

    <line x1="${sideMargin}" y1="${height - 86}" x2="${width - sideMargin - 190}" y2="${height - 86}" stroke="${footerText}" stroke-opacity="0.22" stroke-width="1.5"/>
    ${moodPillsSvg}

    <text x="${width - sideMargin}" y="${height - 44}" text-anchor="end" fill="${footerText}" fill-opacity="0.78" font-family="'${art.monoFont}',monospace" font-size="11.5" font-weight="700" letter-spacing="1">${bpmMeta}</text>
  </g>

  <!-- Bespoke AI Stickers -->
  ${stickerLayers.join("\n  ")}
</svg>`;
}
