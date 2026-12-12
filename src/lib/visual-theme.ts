import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import type { ArtDirection, ArtDirectionStyle, BespokeSticker } from "../db/mongo-types.js";
import type { Tone } from "../types/db.js";

export const MEMENTO_PALETTE = {
  ink: "#0C090D",
  pink: "#E01A4F",
  coral: "#F15946",
  yellow: "#F9C22E",
  cyan: "#53B3CB",
  white: "#FFFFFF",
  warmCream: "#FFF8F1",
  sunnyCream: "#FFF9E8",
  nostalgicPaper: "#F6EFE6",
  epicPaper: "#FFF5F7",
  minimalPaper: "#F7F7F8",
} as const;

export interface ToneThemePreset {
  style: ArtDirectionStyle;
  displayFont: string;
  handFont: string;
  monoFont: string;
  bodyFont: string;
  canvasColor: string;
  inkColor: string;
  primaryAccent: string;
  secondaryAccent: string;
  tertiaryAccent: string;
  darkSurface: string;
  albumSubtitle: string;
  moodTags: string[];
}

export const TONE_PRESETS: Record<Tone, ToneThemePreset> = {
  warm: {
    style: "scrapbook",
    displayFont: "Fraunces",
    handFont: "Caveat",
    monoFont: "Space Mono",
    bodyFont: "Plus Jakarta Sans",
    canvasColor: MEMENTO_PALETTE.warmCream,
    inkColor: MEMENTO_PALETTE.ink,
    primaryAccent: MEMENTO_PALETTE.coral,
    secondaryAccent: MEMENTO_PALETTE.yellow,
    tertiaryAccent: MEMENTO_PALETTE.pink,
    darkSurface: "#171115",
    albumSubtitle: "CRÓNICA DE UN RECUERDO COMPARTIDO",
    moodTags: ["Cálido", "Cercano", "Editorial"],
  },
  funny: {
    style: "scrapbook",
    displayFont: "Bricolage Grotesque",
    handFont: "Caveat",
    monoFont: "Space Mono",
    bodyFont: "Plus Jakarta Sans",
    canvasColor: MEMENTO_PALETTE.sunnyCream,
    inkColor: MEMENTO_PALETTE.ink,
    primaryAccent: MEMENTO_PALETTE.yellow,
    secondaryAccent: MEMENTO_PALETTE.pink,
    tertiaryAccent: MEMENTO_PALETTE.cyan,
    darkSurface: "#14101A",
    albumSubtitle: "EDICIÓN ESPECIAL · RISAS Y CAOS BUENO",
    moodTags: ["Divertido", "Pop", "Espontáneo"],
  },
  nostalgic: {
    style: "film35mm",
    displayFont: "Instrument Serif",
    handFont: "Caveat",
    monoFont: "Space Mono",
    bodyFont: "Plus Jakarta Sans",
    canvasColor: MEMENTO_PALETTE.nostalgicPaper,
    inkColor: MEMENTO_PALETTE.ink,
    primaryAccent: MEMENTO_PALETTE.ink,
    secondaryAccent: MEMENTO_PALETTE.yellow,
    tertiaryAccent: MEMENTO_PALETTE.coral,
    darkSurface: "#0C090D",
    albumSubtitle: "CARRETE 35MM · MEMORIA ARCHIVADA",
    moodTags: ["Nostálgico", "35mm", "Atardecer"],
  },
  epic: {
    style: "poster",
    displayFont: "Unbounded",
    handFont: "Syne",
    monoFont: "Space Mono",
    bodyFont: "Plus Jakarta Sans",
    canvasColor: MEMENTO_PALETTE.epicPaper,
    inkColor: MEMENTO_PALETTE.ink,
    primaryAccent: MEMENTO_PALETTE.pink,
    secondaryAccent: MEMENTO_PALETTE.yellow,
    tertiaryAccent: MEMENTO_PALETTE.cyan,
    darkSurface: "#0C090D",
    albumSubtitle: "ESTRENO EXCLUSIVO · EDICIÓN DE COLECCIÓN",
    moodTags: ["Épico", "Cinematográfico", "Vibrante"],
  },
  minimal: {
    style: "minimal-grid",
    displayFont: "Syne",
    handFont: "Instrument Serif",
    monoFont: "Space Mono",
    bodyFont: "Plus Jakarta Sans",
    canvasColor: MEMENTO_PALETTE.minimalPaper,
    inkColor: MEMENTO_PALETTE.ink,
    primaryAccent: MEMENTO_PALETTE.ink,
    secondaryAccent: MEMENTO_PALETTE.cyan,
    tertiaryAccent: MEMENTO_PALETTE.coral,
    darkSurface: "#0C090D",
    albumSubtitle: "ARCHIVO VISUAL · SERIE LIMITADA",
    moodTags: ["Minimalista", "Limpio", "Atemporal"],
  },
};

export const FONT_MANIFEST: Array<{ family: string; weight: number; style: "normal" | "italic"; file: string }> = [
  { family: "Syne", weight: 700, style: "normal", file: "Syne-Bold.ttf" },
  { family: "Syne", weight: 800, style: "normal", file: "Syne-ExtraBold.ttf" },
  { family: "Fraunces", weight: 700, style: "normal", file: "Fraunces-Bold.ttf" },
  { family: "Fraunces", weight: 700, style: "italic", file: "Fraunces-BoldItalic.ttf" },
  { family: "Instrument Serif", weight: 400, style: "normal", file: "InstrumentSerif-Regular.ttf" },
  { family: "Instrument Serif", weight: 400, style: "italic", file: "InstrumentSerif-Italic.ttf" },
  { family: "Unbounded", weight: 700, style: "normal", file: "Unbounded-Bold.ttf" },
  { family: "Bricolage Grotesque", weight: 700, style: "normal", file: "BricolageGrotesque-Bold.ttf" },
  { family: "Caveat", weight: 700, style: "normal", file: "Caveat-Bold.ttf" },
  { family: "Space Mono", weight: 400, style: "normal", file: "SpaceMono-Regular.ttf" },
  { family: "Space Mono", weight: 700, style: "normal", file: "SpaceMono-Bold.ttf" },
  { family: "Plus Jakarta Sans", weight: 500, style: "normal", file: "PlusJakartaSans-Medium.ttf" },
  { family: "Plus Jakarta Sans", weight: 700, style: "normal", file: "PlusJakartaSans-Bold.ttf" },
];

export const DEFAULT_STICKERS: Record<Tone, BespokeSticker[]> = {
  warm: [
    {
      id: "sunburst",
      name: "Destello cálido",
      label: "Brillo",
      accentColor: MEMENTO_PALETTE.coral,
      svgMarkup:
        '<g stroke="#F15946" stroke-width="3.2" stroke-linecap="round" fill="none"><circle cx="40" cy="40" r="13" fill="#F9C22E" stroke="#0C090D" stroke-width="2.5"/><path d="M40 10V20M40 60V70M10 40H20M60 40H70M19 19L26 26M54 54L61 61M61 19L54 26M26 54L19 61"/></g>',
    },
    {
      id: "heart-doodle",
      name: "Corazón trazado",
      label: "Cariño",
      accentColor: MEMENTO_PALETTE.pink,
      svgMarkup:
        '<path d="M40 64C40 64 15 48 15 30C15 21 22 15 30 15C35 15 38 18 40 22C42 18 45 15 50 15C58 15 65 21 65 30C65 48 40 64 40 64Z" fill="#E01A4F" fill-opacity="0.18" stroke="#E01A4F" stroke-width="3.2" stroke-linejoin="round"/>',
    },
    {
      id: "sparkle-trio",
      name: "Chispas",
      label: "Instante",
      accentColor: MEMENTO_PALETTE.yellow,
      svgMarkup:
        '<g fill="#F9C22E" stroke="#0C090D" stroke-width="2" stroke-linejoin="round"><path d="M38 12L43 32L63 37L43 42L38 62L33 42L13 37L33 32Z"/><path d="M62 12L64 19L71 21L64 23L62 30L60 23L53 21L60 19Z" fill="#53B3CB"/></g>',
    },
    {
      id: "postage",
      name: "Sello postal",
      label: "Recuerdo",
      accentColor: MEMENTO_PALETTE.cyan,
      svgMarkup:
        '<g><rect x="12" y="16" width="56" height="48" rx="6" fill="#FFF8F1" stroke="#0C090D" stroke-width="2.5" stroke-dasharray="5 4"/><path d="M22 48Q32 30 42 42T60 36" fill="none" stroke="#53B3CB" stroke-width="3.5" stroke-linecap="round"/><circle cx="52" cy="28" r="5" fill="#F15946"/></g>',
    },
  ],
  funny: [
    {
      id: "star-pop",
      name: "Estrella pop",
      label: "¡Boom!",
      accentColor: MEMENTO_PALETTE.yellow,
      svgMarkup:
        '<path d="M40 8L48 27L69 25L54 40L64 59L43 52L30 69L29 48L10 40L29 31Z" fill="#F9C22E" stroke="#0C090D" stroke-width="2.8" stroke-linejoin="round"/>',
    },
    {
      id: "lightning",
      name: "Rayo",
      label: "Energía",
      accentColor: MEMENTO_PALETTE.pink,
      svgMarkup:
        '<path d="M45 10L20 44H38L33 70L60 35H42Z" fill="#E01A4F" stroke="#0C090D" stroke-width="2.8" stroke-linejoin="round"/>',
    },
    {
      id: "wave-pop",
      name: "Onda divertida",
      label: "Vibra",
      accentColor: MEMENTO_PALETTE.cyan,
      svgMarkup:
        '<g fill="none" stroke-linecap="round" stroke-width="4.5"><path d="M12 32Q26 18 40 32T68 32" stroke="#53B3CB"/><path d="M12 48Q26 34 40 48T68 48" stroke="#F15946"/></g>',
    },
    {
      id: "smile-badge",
      name: "Insignia sonrisa",
      label: "Risas",
      accentColor: MEMENTO_PALETTE.coral,
      svgMarkup:
        '<g><circle cx="40" cy="40" r="26" fill="#F9C22E" stroke="#0C090D" stroke-width="2.8"/><circle cx="31" cy="34" r="3.2" fill="#0C090D"/><circle cx="49" cy="34" r="3.2" fill="#0C090D"/><path d="M27 45Q40 58 53 45" fill="none" stroke="#0C090D" stroke-width="3" stroke-linecap="round"/></g>',
    },
  ],
  nostalgic: [
    {
      id: "camera-35",
      name: "Cámara 35mm",
      label: "35mm",
      accentColor: MEMENTO_PALETTE.yellow,
      svgMarkup:
        '<g><rect x="12" y="24" width="56" height="38" rx="7" fill="#0C090D" stroke="#0C090D" stroke-width="2"/><rect x="26" y="16" width="18" height="8" rx="3" fill="#F9C22E"/><circle cx="40" cy="43" r="12" fill="#F6EFE6" stroke="#F9C22E" stroke-width="3"/><circle cx="40" cy="43" r="5" fill="#0C090D"/><circle cx="57" cy="32" r="2.8" fill="#F15946"/></g>',
    },
    {
      id: "film-reel",
      name: "Rollo",
      label: "Archivo",
      accentColor: MEMENTO_PALETTE.coral,
      svgMarkup:
        '<g fill="none" stroke="#0C090D" stroke-width="2.6"><circle cx="40" cy="40" r="24" fill="#FFF8F1"/><circle cx="40" cy="40" r="7" fill="#F15946"/><circle cx="40" cy="24" r="4" fill="#0C090D"/><circle cx="40" cy="56" r="4" fill="#0C090D"/><circle cx="24" cy="40" r="4" fill="#0C090D"/><circle cx="56" cy="40" r="4" fill="#0C090D"/></g>',
    },
    {
      id: "ticket",
      name: "Boleto",
      label: "Recuerdo",
      accentColor: MEMENTO_PALETTE.yellow,
      svgMarkup:
        '<g><path d="M12 24H68V34A6 6 0 0 0 68 46V56H12V46A6 6 0 0 0 12 34Z" fill="#F9C22E" stroke="#0C090D" stroke-width="2.5"/><line x1="28" y1="24" x2="28" y2="56" stroke="#0C090D" stroke-width="2" stroke-dasharray="4 4"/></g>',
    },
    {
      id: "moon-star",
      name: "Luna y estrella",
      label: "Noche",
      accentColor: MEMENTO_PALETTE.cyan,
      svgMarkup:
        '<g><path d="M46 16A22 22 0 1 0 62 52A17 17 0 1 1 46 16Z" fill="#0C090D"/><path d="M56 16L59 24L67 27L59 30L56 38L53 30L45 27L53 24Z" fill="#F9C22E"/></g>',
    },
  ],
  epic: [
    {
      id: "crown-spark",
      name: "Corona",
      label: "Legendario",
      accentColor: MEMENTO_PALETTE.yellow,
      svgMarkup:
        '<path d="M14 56L10 24L28 38L40 16L52 38L70 24L66 56Z" fill="#F9C22E" stroke="#0C090D" stroke-width="2.8" stroke-linejoin="round"/>',
    },
    {
      id: "compass",
      name: "Brújula",
      label: "Ruta",
      accentColor: MEMENTO_PALETTE.pink,
      svgMarkup:
        '<g><circle cx="40" cy="40" r="25" fill="#FFF5F7" stroke="#0C090D" stroke-width="2.8"/><polygon points="40,16 48,40 40,64 32,40" fill="#E01A4F"/><circle cx="40" cy="40" r="4" fill="#F9C22E"/></g>',
    },
    {
      id: "bolt-burst",
      name: "Impacto",
      label: "Clímax",
      accentColor: MEMENTO_PALETTE.cyan,
      svgMarkup:
        '<g stroke="#0C090D" stroke-width="2.5"><polygon points="40,10 47,30 68,26 53,42 66,58 45,52 38,70 33,50 12,52 27,37 16,20 35,28" fill="#53B3CB"/></g>',
    },
    {
      id: "mountain-peak",
      name: "Cumbre",
      label: "Aventura",
      accentColor: MEMENTO_PALETTE.coral,
      svgMarkup:
        '<g stroke="#0C090D" stroke-width="2.5" stroke-linejoin="round"><polygon points="10,60 34,20 56,60" fill="#E01A4F"/><polygon points="36,60 54,30 72,60" fill="#F15946"/><polygon points="34,20 27,33 41,33" fill="#FFFFFF"/></g>',
    },
  ],
  minimal: [
    {
      id: "asterisk",
      name: "Asterisco editorial",
      label: "Nota",
      accentColor: MEMENTO_PALETTE.cyan,
      svgMarkup:
        '<g stroke="#53B3CB" stroke-width="4" stroke-linecap="round"><line x1="40" y1="14" x2="40" y2="66"/><line x1="17" y1="27" x2="63" y2="53"/><line x1="63" y1="27" x2="17" y2="53"/></g>',
    },
    {
      id: "frame-mark",
      name: "Encuadre",
      label: "Foco",
      accentColor: MEMENTO_PALETTE.ink,
      svgMarkup:
        '<g fill="none" stroke="#0C090D" stroke-width="3" stroke-linecap="round"><path d="M16 28V16H28M52 16H64V28M64 52V64H52M28 64H16V52"/><circle cx="40" cy="40" r="5" fill="#E01A4F" stroke="none"/></g>',
    },
    {
      id: "orbit",
      name: "Órbita",
      label: "Ciclo",
      accentColor: MEMENTO_PALETTE.coral,
      svgMarkup:
        '<g fill="none" stroke="#0C090D" stroke-width="2.4"><ellipse cx="40" cy="40" rx="26" ry="12" transform="rotate(-24 40 40)"/><circle cx="56" cy="28" r="5" fill="#F15946" stroke="none"/></g>',
    },
    {
      id: "dot-grid",
      name: "Trama",
      label: "Serie",
      accentColor: MEMENTO_PALETTE.yellow,
      svgMarkup:
        '<g fill="#0C090D"><circle cx="24" cy="24" r="4"/><circle cx="40" cy="24" r="4"/><circle cx="56" cy="24" r="4" fill="#53B3CB"/><circle cx="24" cy="40" r="4"/><circle cx="40" cy="40" r="4" fill="#F9C22E"/><circle cx="56" cy="40" r="4"/><circle cx="24" cy="56" r="4" fill="#E01A4F"/><circle cx="40" cy="56" r="4"/><circle cx="56" cy="56" r="4"/></g>',
    },
  ],
};

let cachedFontsDir: string | null | undefined;
let cachedFontFiles: string[] | null = null;
const fontBase64Cache = new Map<string, string>();
let cachedBrandMarkDataUri: string | null | undefined;

export const MEMENTO_MARK_ASPECT = 144 / 91;

export function resolveBrandMarkPath(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../assets/brand/memento-mark.png"),
    resolve(process.cwd(), "assets/brand/memento-mark.png"),
    resolve(process.cwd(), "memento-backend/assets/brand/memento-mark.png"),
    resolve(process.cwd(), "../Memento-frontend/public/assets/brand/memento-mark.png"),
  ];
  for (const filePath of candidates) {
    if (existsSync(filePath)) return filePath;
  }
  return null;
}

export function getBrandMarkDataUri(): string | null {
  if (cachedBrandMarkDataUri !== undefined) return cachedBrandMarkDataUri;
  const filePath = resolveBrandMarkPath();
  if (!filePath) {
    cachedBrandMarkDataUri = null;
    return null;
  }
  cachedBrandMarkDataUri = `data:image/png;base64,${readFileSync(filePath).toString("base64")}`;
  return cachedBrandMarkDataUri;
}

export function renderMementoMarkSvg(x: number, y: number, height: number): string {
  const uri = getBrandMarkDataUri();
  const width = Math.round(height * MEMENTO_MARK_ASPECT);
  if (uri) {
    return `<image x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet" href="${uri}"/>`;
  }
  // Vector fallback faithful to the official tricolor Memento mark (144x91 viewBox)
  const sx = (width / 144).toFixed(4);
  const sy = (height / 91).toFixed(4);
  return `<g transform="translate(${x} ${y}) scale(${sx} ${sy})">
    <path d="M2 62 V38 C2 16 20 2 44 2 C58 2 69 7 76 16 C83 7 95 2 109 2 C131 2 142 17 142 38 V89 H118 V40 C118 28 111 21 100 21 C88 21 80 28 80 41 V54 L65 68 V41 C65 28 57 21 46 21 C34 21 26 28 26 40 V46 L2 62 Z" fill="#E01A4F"/>
    <path d="M2 75 L46 33 V64 C46 78 36 89 22 89 H2 Z" fill="#53B3CB"/>
    <path d="M65 73 L100 35 V64 C100 78 90 89 76 89 H65 Z" fill="#F9C22E"/>
  </g>`;
}

export function renderMementoLockupSvg(options: {
  x: number;
  y: number;
  markHeight: number;
  wordmarkColor: string;
  wordmarkFont?: string;
  centered?: boolean;
}): string {
  const { x, y, markHeight, wordmarkColor, wordmarkFont = "Plus Jakarta Sans", centered = false } = options;
  const markW = Math.round(markHeight * MEMENTO_MARK_ASPECT);
  const gap = Math.round(markHeight * 0.34);
  const fontSize = Math.round(markHeight * 0.88);
  const approxWordW = Math.round(fontSize * 4.45);
  const totalW = markW + gap + approxWordW;
  const startX = centered ? Math.round(x - totalW / 2) : x;
  const textY = Math.round(y + markHeight * 0.78);
  return `<g>
    ${renderMementoMarkSvg(startX, y, markHeight)}
    <text x="${startX + markW + gap}" y="${textY}" fill="${wordmarkColor}" font-family="'${wordmarkFont}','Plus Jakarta Sans',sans-serif" font-size="${fontSize}" font-weight="700" letter-spacing="-0.6">memento</text>
  </g>`;
}

export function resolveFontsDir(): string | null {
  if (cachedFontsDir !== undefined) return cachedFontsDir;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../../assets/fonts"),
    resolve(process.cwd(), "assets/fonts"),
    resolve(process.cwd(), "memento-backend/assets/fonts"),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) {
      cachedFontsDir = dir;
      return dir;
    }
  }
  cachedFontsDir = null;
  return null;
}

export function getBundledFontFiles(): string[] {
  if (cachedFontFiles) return cachedFontFiles;
  const dir = resolveFontsDir();
  if (!dir) return [];
  cachedFontFiles = readdirSync(dir)
    .filter((file) => /\.(ttf|otf)$/i.test(file))
    .map((file) => join(dir, file));
  return cachedFontFiles;
}

export function buildEmbeddedFontCss(families: string[]): string {
  const dir = resolveFontsDir();
  if (!dir) return "";
  const needed = new Set(families.map((family) => family.trim().toLowerCase()));
  const rules: string[] = [];
  for (const entry of FONT_MANIFEST) {
    if (!needed.has(entry.family.toLowerCase())) continue;
    const filePath = join(dir, entry.file);
    if (!existsSync(filePath)) continue;
    let b64 = fontBase64Cache.get(filePath);
    if (!b64) {
      b64 = readFileSync(filePath).toString("base64");
      fontBase64Cache.set(filePath, b64);
    }
    rules.push(
      `@font-face{font-family:'${entry.family}';font-style:${entry.style};font-weight:${entry.weight};src:url(data:font/ttf;base64,${b64}) format('truetype');}`,
    );
  }
  return rules.join("");
}

export function renderSvgToPng(svg: string, width?: number): Buffer {
  const fontFiles = getBundledFontFiles();
  const resvg = new Resvg(svg, {
    ...(width ? { fitTo: { mode: "width", value: width } } : {}),
    font: {
      fontFiles,
      loadSystemFonts: fontFiles.length === 0,
      defaultFontFamily: "Plus Jakarta Sans",
    },
  });
  return Buffer.from(resvg.render().asPng());
}

const ALLOWED_SVG_TAGS = new Set(["g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);

export function sanitizeStickerMarkup(raw: string): string | null {
  const cleaned = raw
    .replace(/<\?xml[^>]*\?>/gi, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<svg[^>]*>/gi, "")
    .replace(/<\/svg>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/on[a-z]+\s*=\s*["'][^"']*["']/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/href\s*=\s*["'][^"']*["']/gi, "")
    .trim();

  if (!cleaned || cleaned.length > 2600) return null;
  const tagMatches = [...cleaned.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)\b/g)];
  if (tagMatches.length === 0) return null;
  for (const match of tagMatches) {
    const tag = (match[1] ?? "").toLowerCase();
    if (!ALLOWED_SVG_TAGS.has(tag)) return null;
  }
  return cleaned;
}

export function defaultArtDirection(tone: Tone, momentNotes: Record<string, string> = {}): ArtDirection {
  const preset = TONE_PRESETS[tone];
  return {
    style: preset.style,
    displayFont: preset.displayFont,
    handFont: preset.handFont,
    monoFont: preset.monoFont,
    bodyFont: preset.bodyFont,
    canvasColor: preset.canvasColor,
    inkColor: preset.inkColor,
    primaryAccent: preset.primaryAccent,
    secondaryAccent: preset.secondaryAccent,
    tertiaryAccent: preset.tertiaryAccent,
    albumSubtitle: preset.albumSubtitle,
    moodTags: [...preset.moodTags],
    stickerSet: DEFAULT_STICKERS[tone],
    momentNotes,
    captionHighlights: {},
  };
}

export function resolveArtDirection(tone: Tone, art?: ArtDirection | null): ArtDirection {
  const fallback = defaultArtDirection(tone);
  if (!art) return fallback;
  const validStickers = (art.stickerSet ?? [])
    .map((sticker) => {
      const safe = sanitizeStickerMarkup(sticker.svgMarkup);
      return safe ? { ...sticker, svgMarkup: safe } : null;
    })
    .filter((sticker): sticker is BespokeSticker => Boolean(sticker));

  return {
    ...fallback,
    ...art,
    stickerSet: validStickers.length >= 2 ? validStickers : fallback.stickerSet,
    moodTags: art.moodTags?.length ? art.moodTags.slice(0, 4) : fallback.moodTags,
    momentNotes: art.momentNotes ?? {},
    captionHighlights: art.captionHighlights ?? {},
  };
}

export function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function wrapText(value: string, maxChars: number, maxLines: number): string[] {
  const words = value.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word.length > maxChars ? `${word.slice(0, Math.max(1, maxChars - 1))}…` : word;
      continue;
    }
    if (`${current} ${word}`.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (lines.length >= maxLines) {
        const last = lines[maxLines - 1] ?? "";
        lines[maxLines - 1] = last.endsWith("…") ? last : `${last.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
        return lines;
      }
      current = word.length > maxChars ? `${word.slice(0, Math.max(1, maxChars - 1))}…` : word;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}
