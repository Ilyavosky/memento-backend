import type { ArtDirection, MusicBrief, PlanMoment } from "../db/mongo-types.js";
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

export interface AlbumCoverOptions {
  title: string;
  tone: Tone;
  coverPhoto: { mimeType: string; bytes: Buffer };
  coverAuthor?: string | null;
  moments: PlanMoment[];
  artDirection?: ArtDirection | null;
  musicBrief?: MusicBrief | null;
}

export function buildAlbumCoverSvg(options: AlbumCoverOptions): string {
  const size = 1200;
  const art = resolveArtDirection(options.tone, options.artDirection);
  const fontCss = buildEmbeddedFontCss([art.displayFont, art.handFont, art.monoFont, art.bodyFont]);
  const coverUri = `data:${options.coverPhoto.mimeType};base64,${options.coverPhoto.bytes.toString("base64")}`;

  const titleLines = wrapText(options.title || "Nuestro Memento", 20, 2).map(xmlEscape);
  const titleFontSize = titleLines.length > 1 ? 54 : 64;
  const subtitle = xmlEscape((art.albumSubtitle || "EDICIÓN DE COLECCIÓN").slice(0, 48));
  const genre = xmlEscape((options.musicBrief?.genre ?? "ORIGINAL SOUNDTRACK").toLocaleUpperCase("es").slice(0, 32));
  const bpm = options.musicBrief?.bpm ? `${options.musicBrief.bpm} BPM` : "MEMENTO STUDIO";

  const tracks = options.moments.slice(0, 4).map((moment, index) => {
    const label = xmlEscape(wrapText(moment.headline || moment.title, 26, 1)[0] ?? `Capítulo ${index + 1}`);
    const y = 928 + index * 46;
    return `<g>
      <text x="108" y="${y}" fill="${art.secondaryAccent}" font-family="'${art.monoFont}',monospace" font-size="15" font-weight="700">${String(index + 1).padStart(2, "0")}</text>
      <text x="150" y="${y}" fill="#FFFFFF" fill-opacity="0.92" font-family="'${art.bodyFont}',sans-serif" font-size="18" font-weight="600">${label}</text>
      <line x1="108" y1="${y + 14}" x2="680" y2="${y + 14}" stroke="#FFFFFF" stroke-opacity="0.12" stroke-width="1"/>
    </g>`;
  });

  const stickerA = art.stickerSet[0];
  const stickerB = art.stickerSet[1];
  const labelIsLight = art.primaryAccent.toUpperCase() === MEMENTO_PALETTE.yellow;
  const vinylLabelText = labelIsLight ? MEMENTO_PALETTE.ink : "#FFFFFF";

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <style>${fontCss}</style>
    <clipPath id="cover-photo-clip">
      <rect x="92" y="128" width="600" height="580" rx="26"/>
    </clipPath>
    <linearGradient id="sleeve-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#141017"/>
      <stop offset="100%" stop-color="#0C090D"/>
    </linearGradient>
    <linearGradient id="vinyl-sheen" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2B2630"/>
      <stop offset="50%" stop-color="#0C090D"/>
      <stop offset="100%" stop-color="#211C26"/>
    </linearGradient>
    <filter id="deep-shadow" x="-20%" y="-20%" width="145%" height="145%">
      <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#000000" flood-opacity="0.55"/>
    </filter>
  </defs>

  <rect width="${size}" height="${size}" fill="url(#sleeve-bg)"/>
  <circle cx="1040" cy="180" r="240" fill="${art.primaryAccent}" fill-opacity="0.22"/>
  <circle cx="160" cy="1080" r="220" fill="${art.tertiaryAccent}" fill-opacity="0.18"/>

  <!-- Peeking Collectible Vinyl Record -->
  <g transform="translate(830 420)" filter="url(#deep-shadow)">
    <circle cx="0" cy="0" r="290" fill="url(#vinyl-sheen)" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="3"/>
    <circle cx="0" cy="0" r="250" fill="none" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="1.5"/>
    <circle cx="0" cy="0" r="215" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="1.5"/>
    <circle cx="0" cy="0" r="180" fill="none" stroke="#FFFFFF" stroke-opacity="0.08" stroke-width="1.5"/>
    <circle cx="0" cy="0" r="145" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="1.5"/>
    <circle cx="0" cy="0" r="106" fill="${art.primaryAccent}"/>
    <circle cx="0" cy="0" r="92" fill="none" stroke="${art.secondaryAccent}" stroke-width="3" stroke-dasharray="6 6"/>
    <rect x="-26" y="-64" width="52" height="34" rx="10" fill="#FFFFFF" fill-opacity="0.95"/>
    ${renderMementoMarkSvg(-17.5, -58, 22)}
    <text x="0" y="48" text-anchor="middle" fill="${vinylLabelText}" font-family="'${art.monoFont}',monospace" font-size="13.5" font-weight="700">${xmlEscape(bpm)}</text>
    <circle cx="0" cy="0" r="16" fill="#0C090D" stroke="#FFFFFF" stroke-opacity="0.3" stroke-width="2"/>
  </g>

  <!-- Top Masthead (Official Memento Brand Mark) -->
  <g>
    ${renderMementoMarkSvg(92, 54, 30)}
    <text x="${92 + Math.round(30 * MEMENTO_MARK_ASPECT) + 12}" y="77" fill="#FFFFFF" font-family="'${art.bodyFont}','Plus Jakarta Sans',sans-serif" font-size="25" font-weight="700" letter-spacing="-0.6">memento</text>
    <text x="${92 + Math.round(30 * MEMENTO_MARK_ASPECT) + 144}" y="76" fill="${art.secondaryAccent}" font-family="'${art.monoFont}',monospace" font-size="14" font-weight="700" letter-spacing="2.2">· ORIGINAL SOUNDTRACK</text>
  </g>

  <!-- Hero Album Artwork Card -->
  <g filter="url(#deep-shadow)">
    <rect x="80" y="116" width="624" height="604" rx="32" fill="#FFFFFF"/>
    <image x="92" y="128" width="600" height="580" preserveAspectRatio="xMidYMid slice" clip-path="url(#cover-photo-clip)" href="${coverUri}"/>
    ${
      options.coverAuthor
        ? `<rect x="110" y="654" width="${Math.min(280, Math.max(130, options.coverAuthor.length * 9 + 72))}" height="34" rx="17" fill="#0C090D" fill-opacity="0.78"/>
           <text x="128" y="676" fill="#FFFFFF" font-family="'${art.monoFont}',monospace" font-size="12.5" font-weight="700">FOTO · ${xmlEscape(options.coverAuthor.slice(0, 22).toLocaleUpperCase("es"))}</text>`
        : ""
    }
  </g>

  <!-- Handwritten Edition Tag -->
  <g transform="translate(592 140) rotate(8)">
    <rect x="-12" y="-12" width="168" height="46" rx="23" fill="${art.secondaryAccent}" stroke="#0C090D" stroke-width="2.5"/>
    <text x="72" y="18" text-anchor="middle" fill="${MEMENTO_PALETTE.ink}" font-family="'${art.handFont}','Caveat',cursive" font-size="25" font-weight="700">Edición #01</text>
  </g>

  <!-- Title & Tracklist -->
  <text x="92" y="788" fill="#FFFFFF" font-family="'${art.displayFont}','Syne',sans-serif" font-size="${titleFontSize}" font-weight="700" letter-spacing="-0.8">
    <tspan x="92" dy="0">${titleLines[0] ?? "Nuestro Memento"}</tspan>
    ${titleLines[1] ? `<tspan x="92" dy="${Math.round(titleFontSize * 1.12)}">${titleLines[1]}</tspan>` : ""}
  </text>

  <text x="92" y="${titleLines.length > 1 ? 884 : 836}" fill="${art.secondaryAccent}" font-family="'${art.monoFont}',monospace" font-size="14" font-weight="700" letter-spacing="1.6">${subtitle}</text>

  <g transform="translate(0 ${titleLines.length > 1 ? 0 : -24})">
    ${tracks.join("\n    ")}
  </g>

  <!-- Right-side Genre & Soundbar Badge -->
  <g transform="translate(764 812)">
    <rect x="0" y="0" width="348" height="296" rx="28" fill="#FFFFFF" fill-opacity="0.06" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="1.5"/>
    <text x="30" y="48" fill="${art.secondaryAccent}" font-family="'${art.monoFont}',monospace" font-size="13" font-weight="700" letter-spacing="1.8">BANDA SONORA IA</text>
    <text x="30" y="86" fill="#FFFFFF" font-family="'${art.displayFont}','Syne',sans-serif" font-size="24" font-weight="700">${genre}</text>
    <text x="30" y="118" fill="#FFFFFF" fill-opacity="0.72" font-family="'${art.monoFont}',monospace" font-size="14" font-weight="700">${xmlEscape(bpm)} · ${options.moments.length} CAPÍTULOS</text>

    <!-- Stylized Waveform Bars -->
    <g transform="translate(30 156)">
      ${[22, 46, 74, 38, 86, 62, 92, 44, 70, 52, 82, 34, 58, 28]
        .map(
          (barH, idx) =>
            `<rect x="${idx * 20}" y="${96 - barH}" width="11" height="${barH}" rx="5.5" fill="${idx % 3 === 0 ? art.primaryAccent : idx % 3 === 1 ? art.secondaryAccent : art.tertiaryAccent}"/>`,
        )
        .join("")}
    </g>
  </g>

  ${stickerA ? `<g transform="translate(998 670) rotate(12)"><circle cx="48" cy="48" r="50" fill="#FFFFFF"/><g transform="translate(8 8) scale(1)">${stickerA.svgMarkup}</g></g>` : ""}
  ${stickerB ? `<g transform="translate(650 662) rotate(-10)"><circle cx="42" cy="42" r="44" fill="#FFFFFF"/><g transform="translate(6 6) scale(0.9)">${stickerB.svgMarkup}</g></g>` : ""}
</svg>`;
}
