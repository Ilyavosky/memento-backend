import type { ColorGrade, DesignTransition, PlanDesign, PlanDesignMoment, PlanMoment } from "../../db/mongo-types.js";
import type { Orientation, Tone } from "../../types/db.js";
import type { ShotstackEdit } from "./client.js";

export interface RenderSource {
  kind: "photo" | "video";
  src: string;
  aspect?: number;
  focus?: { x: number; y: number };
}

export type RenderResolution = "hd" | "1080";

export interface MusicInput {
  src: string;
  durationSeconds?: number;
  volume?: number;
}

export interface BuildEditOptions {
  title?: string;
  closingText?: string;
  brandMarkUrl?: string;
  music?: MusicInput;
  resolution?: RenderResolution;
  stackLayout?: boolean;
  tone?: Tone;
}

type Clip = Record<string, unknown>;
type Focus = { x: number; y: number };

export const ASPECT_RATIO: Record<Orientation, string> = {
  vertical: "9:16",
  horizontal: "16:9",
  square: "1:1",
};

export const DEFAULT_BPM = 100;
export const INTRO_SECONDS = 3;
export const OUTRO_SECONDS = 2.5;
export const CROSSFADE_SECONDS = 0.6;
export const MUSIC_VOLUME = 0.35;
export const TEASER_MAX_SHOTS = 4;
export const PUNCH_FACTOR = 1.3;

const VIEWPORT: Record<Orientation, { width: number; height: number }> = {
  vertical: { width: 720, height: 1280 },
  horizontal: { width: 1280, height: 720 },
  square: { width: 720, height: 720 },
};

const CAPTION_LAYOUT: Record<Orientation, { widthRatio: number; heightRatio: number; fontSize: number; lift: number }> = {
  vertical: { widthRatio: 0.86, heightRatio: 0.28, fontSize: 38, lift: 0.12 },
  horizontal: { widthRatio: 0.78, heightRatio: 0.32, fontSize: 36, lift: 0.06 },
  square: { widthRatio: 0.86, heightRatio: 0.36, fontSize: 34, lift: 0.06 },
};

const HEADLINE_FONT: Record<Orientation, number> = { vertical: 76, horizontal: 70, square: 66 };

const VIDEO_STYLE: Record<Tone, { displayFont: string; panel: string; panelText: string; accent: string; headlineAnimation: string }> = {
  warm: { displayFont: "Arapey", panel: "#F15946", panelText: "#ffffff", accent: "#F9C22E", headlineAnimation: "ascend" },
  funny: { displayFont: "Permanent Marker", panel: "#F9C22E", panelText: "#0C090D", accent: "#F15946", headlineAnimation: "ascend" },
  nostalgic: { displayFont: "Arapey", panel: "#0C090D", panelText: "#ffffff", accent: "#F9C22E", headlineAnimation: "fadeIn" },
  epic: { displayFont: "Montserrat", panel: "#E01A4F", panelText: "#ffffff", accent: "#F9C22E", headlineAnimation: "slideIn" },
  minimal: { displayFont: "Work Sans", panel: "#0C090D", panelText: "#ffffff", accent: "#53B3CB", headlineAnimation: "fadeIn" },
};

const BLACK = "#000000";
const WHITE = "#ffffff";
const KEN_BURNS = ["zoomInSlow", "zoomOutSlow"] as const;
const FILL_TOLERANCE = 0.45;
const SINGLE_FILL_TOLERANCE = 0.22;
const MIN_SPLIT_SECONDS = 2.4;
const CELL_STAGGER = 0.18;
const FLASH_SECONDS = 0.2;

export function beatSeconds(bpm?: number): number {
  return 60 / (bpm && bpm > 0 ? bpm : DEFAULT_BPM);
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function tidy(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function onGrid(seconds: number, beat: number, hasBpm: boolean): number {
  return hasBpm ? Math.ceil(seconds / beat - 1e-6) * beat : seconds;
}

export interface TimelineLayout {
  beat: number;
  teaser: string[];
  teaserShot: number;
  teaserSeconds: number;
  titleSeconds: number;
  introSeconds: number;
  starts: number[];
  durations: number[];
  bodyEnd: number;
  outroSeconds: number;
  total: number;
}

export function layoutTimeline(
  moments: PlanMoment[],
  design: PlanDesign,
  flags: { hasTitle: boolean; hasClosing: boolean },
): TimelineLayout {
  const hasBpm = Boolean(design.bpm);
  const beat = beatSeconds(design.bpm);
  const inStory = new Set(moments.flatMap((moment) => moment.mediaIds));
  const teaser =
    flags.hasTitle && hasBpm
      ? [...new Set(design.teaserMediaIds ?? [])].filter((id) => inStory.has(id)).slice(0, TEASER_MAX_SHOTS)
      : [];
  const useTeaser = teaser.length >= 2;
  const teaserShot = beat <= 0.9 ? beat : beat / 2;
  const teaserSeconds = useTeaser ? teaser.length * teaserShot : 0;
  const titleSeconds = flags.hasTitle ? onGrid(INTRO_SECONDS, beat, hasBpm) : 0;
  const introSeconds = teaserSeconds + titleSeconds;
  const outroSeconds = flags.hasClosing ? onGrid(OUTRO_SECONDS, beat, hasBpm) : 0;

  const byId = new Map(design.moments.map((moment) => [moment.id, moment]));
  const durations = moments.map((moment) => byId.get(moment.id)?.durationSeconds ?? moment.mediaIds.length * 4);
  const starts: number[] = [];
  let cursor = introSeconds;
  for (const duration of durations) {
    starts.push(cursor);
    cursor += duration;
  }

  return {
    beat,
    teaser: useTeaser ? teaser : [],
    teaserShot,
    teaserSeconds,
    titleSeconds,
    introSeconds,
    starts,
    durations,
    bodyEnd: cursor,
    outroSeconds,
    total: cursor + outroSeconds,
  };
}

function transitionFor(kind: DesignTransition): { in: string; out: string } | undefined {
  switch (kind) {
    case "fade":
      return { in: "fade", out: "fade" };
    case "slide":
      return { in: "slideLeft", out: "slideLeft" };
    case "zoom":
      return { in: "zoom", out: "fade" };
    case "wipe":
      return { in: "wipeLeft", out: "fade" };
    case "carousel":
      return { in: "carouselLeft", out: "fade" };
    default:
      return undefined;
  }
}

function gradeFilter(grade: ColorGrade | undefined): string | undefined {
  return grade === "muted" || grade === "boost" ? grade : undefined;
}

function fillsFrame(aspect: number | undefined, frame: number, tolerance: number): boolean {
  if (!aspect || aspect <= 0) return false;
  return Math.abs(Math.log(aspect / frame)) <= tolerance;
}

export function punchFrame(focus: Focus | undefined, factor: number): { scale: number; offset: { x: number; y: number } } {
  const point = focus ?? { x: 0.5, y: 0.38 };
  const limit = (factor - 1) / 2;
  return {
    scale: factor,
    offset: {
      x: round(clamp((0.5 - point.x) * factor, -limit, limit)),
      y: round(clamp((point.y - 0.5) * factor, -limit, limit)),
    },
  };
}

function mediaAsset(source: RenderSource, volume: number): Record<string, unknown> {
  return source.kind === "photo" ? { type: "image", src: source.src } : { type: "video", src: source.src, volume };
}

function captionClip(text: string, start: number, length: number, orientation: Orientation, scale: number): Clip {
  const view = VIEWPORT[orientation];
  const layout = CAPTION_LAYOUT[orientation];
  return {
    asset: {
      type: "rich-text",
      text,
      font: { family: "Work Sans", size: Math.round(layout.fontSize * scale), weight: "600", color: WHITE },
      style: { lineHeight: 1.25 },
      stroke: { width: 1 * scale, color: BLACK, opacity: 0.6 },
      background: { color: BLACK, opacity: 0.5, borderRadius: 18 * scale, padding: Math.round(16 * scale), wrap: true },
      align: { horizontal: "center", vertical: "middle" },
      animation: { preset: "fadeIn", duration: 0.35, style: "word" },
    },
    start: round(start),
    length: round(length),
    width: Math.round(view.width * layout.widthRatio * scale),
    height: Math.round(view.height * layout.heightRatio * scale),
    position: "bottom",
    offset: { x: 0, y: layout.lift },
    transition: { in: "fade", out: "fade" },
  };
}

function headlineClip(text: string, start: number, length: number, orientation: Orientation, scale: number, tone: Tone): Clip {
  const view = VIEWPORT[orientation];
  const theme = VIDEO_STYLE[tone];
  const size = HEADLINE_FONT[orientation] * (text.length > 24 ? 0.8 : 1);
  return {
    asset: {
      type: "rich-text",
      text: text.toLocaleUpperCase("es"),
      font: { family: theme.displayFont, size: Math.round(size * scale), weight: "800", color: theme.accent },
      style: { lineHeight: 1.05, letterSpacing: 1 * scale },
      stroke: { width: 3 * scale, color: BLACK, opacity: 0.85 },
      shadow: { offsetX: 0, offsetY: 5 * scale, blur: 16 * scale, color: BLACK, opacity: 0.6 },
      align: { horizontal: "center", vertical: "middle" },
      animation: { preset: theme.headlineAnimation, duration: 0.7, ...(theme.headlineAnimation === "slideIn" ? { direction: "up" } : {}) },
    },
    start: round(start),
    length: round(length),
    width: Math.round(view.width * 0.9 * scale),
    height: Math.round(view.height * 0.3 * scale),
    position: "center",
    transition: { out: "fade" },
  };
}

function cardTextClip(
  text: string,
  start: number,
  length: number,
  orientation: Orientation,
  scale: number,
  fontSize: number,
  weight: string,
  tone: Tone,
): Clip {
  const view = VIEWPORT[orientation];
  const theme = VIDEO_STYLE[tone];
  return {
    asset: {
      type: "rich-text",
      text,
      font: { family: theme.displayFont, size: Math.round(fontSize * scale), weight, color: theme.panelText },
      style: { lineHeight: 1.15 },
      shadow: { offsetX: 0, offsetY: 4 * scale, blur: 14 * scale, color: BLACK, opacity: 0.6 },
      background: { color: theme.panel, opacity: 0.94, borderRadius: 22 * scale, padding: Math.round(22 * scale), wrap: true },
      align: { horizontal: "center", vertical: "middle" },
      animation: { preset: theme.headlineAnimation, duration: 0.85, ...(theme.headlineAnimation === "slideIn" ? { direction: "up" } : {}) },
    },
    start: round(start),
    length: round(length),
    width: Math.round(view.width * 0.84 * scale),
    height: Math.round(view.height * 0.4 * scale),
    position: "center",
    transition: { out: "fade" },
  };
}

function flashClip(at: number, orientation: Orientation, scale: number): Clip {
  const view = VIEWPORT[orientation];
  return {
    asset: {
      type: "shape",
      shape: "rectangle",
      rectangle: { width: Math.round(view.width * scale), height: Math.round(view.height * scale) },
      fill: { color: WHITE, opacity: 0.85 },
    },
    start: round(Math.max(0, at - 0.04)),
    length: FLASH_SECONDS,
    transition: { out: "fade" },
  };
}

type CellPosition = "top" | "center" | "bottom" | "left" | "right";

function cellSpec(
  orientation: Orientation,
  count: number,
  index: number,
  scale: number,
): { width: number; height: number; position: CellPosition; transitionIn: string; frameAspect: number } {
  const view = VIEWPORT[orientation];
  const rows = orientation !== "horizontal";
  const full = rows ? view.height : view.width;
  const size = Math.round((full / count) * scale);
  const width = rows ? Math.round(view.width * scale) : size;
  const height = rows ? size : Math.round(view.height * scale);
  const last = count - 1;
  const middle = index !== 0 && index !== last;
  if (rows) {
    return {
      width,
      height,
      position: index === 0 ? "top" : index === last ? "bottom" : "center",
      transitionIn: index === 0 ? "carouselDown" : index === last ? "carouselUp" : "fade",
      frameAspect: width / height,
    };
  }
  return {
    width,
    height,
    position: index === 0 ? "left" : index === last ? "right" : "center",
    transitionIn: middle ? "fade" : index === 0 ? "carouselRight" : "carouselLeft",
    frameAspect: width / height,
  };
}

type Layout = "single" | "stack" | "burst";

function resolveLayout(settings: PlanDesignMoment | undefined, count: number, stackEnabled: boolean): Layout {
  if (settings?.layout === "stack" && stackEnabled && count >= 2 && count <= 3) return "stack";
  if (settings?.layout === "burst" && count >= 3) return "burst";
  return "single";
}

interface ShotSpec {
  source: RenderSource;
  start: number;
  length: number;
  crop: boolean;
  volume?: number;
  scale?: number;
  offset?: { x: number; y: number };
  effect?: string;
  filter?: string;
  transitionIn?: string;
  transitionOut?: string;
}

export function buildEdit(
  moments: PlanMoment[],
  design: PlanDesign,
  resolve: (mediaId: string) => RenderSource,
  options: BuildEditOptions = {},
): { edit: ShotstackEdit; totalSeconds: number } {
  const resolution = options.resolution ?? "hd";
  const scale = resolution === "1080" ? 1.5 : 1;
  const orientation = design.orientation;
  const view = VIEWPORT[orientation];
  const viewAspect = view.width / view.height;
  const title = tidy(options.title ?? "");
  const closing = tidy(options.closingText ?? "");
  const stackEnabled = options.stackLayout !== false;
  const musicVolume = options.music?.volume ?? MUSIC_VOLUME;
  const videoVolume = options.music ? 0.5 : 1;
  const tone = options.tone ?? "warm";
  const grade = gradeFilter(design.grade);

  const timeline = layoutTimeline(moments, design, { hasTitle: Boolean(title), hasClosing: Boolean(closing) });
  const settingsById = new Map(design.moments.map((moment) => [moment.id, moment]));

  const textClips: Clip[] = [];
  const flashClips: Clip[] = [];
  const backdropClips: Clip[] = [];
  const cellTracks: Clip[][] = [[], [], []];
  const foreground: [Clip[], Clip[]] = [[], []];
  const background: [Clip[], Clip[]] = [[], []];
  let laneCounter = 0;

  const safeResolve = (mediaId: string | null | undefined): RenderSource | null => {
    if (!mediaId) return null;
    try {
      return resolve(mediaId);
    } catch {
      return null;
    }
  };

  const addShot = (spec: ShotSpec): void => {
    const lane = laneCounter % 2;
    laneCounter += 1;
    const crop = spec.source.kind === "video" || spec.crop;
    const clip: Clip = {
      asset: mediaAsset(spec.source, spec.volume ?? 0),
      start: round(spec.start),
      length: round(spec.length),
      fit: crop ? "crop" : "contain",
    };
    const transition: Record<string, string> = {};
    if (spec.transitionIn) transition.in = spec.transitionIn;
    if (spec.transitionOut) transition.out = spec.transitionOut;
    if (Object.keys(transition).length > 0) clip.transition = transition;
    if (spec.scale && spec.scale !== 1) clip.scale = round(spec.scale);
    if (spec.offset) clip.offset = spec.offset;
    if (spec.effect && spec.source.kind === "photo") clip.effect = spec.effect;
    if (spec.filter) clip.filter = spec.filter;
    foreground[lane]!.push(clip);

    if (!crop) {
      const blurTransition: Record<string, string> = {};
      if (spec.transitionIn) blurTransition.in = "fade";
      if (spec.transitionOut) blurTransition.out = "fade";
      background[lane]!.push({
        asset: mediaAsset(spec.source, 0),
        start: round(spec.start),
        length: round(spec.length),
        fit: "crop",
        filter: "blur",
        ...(Object.keys(blurTransition).length > 0 ? { transition: blurTransition } : {}),
      });
    }
  };

  if (timeline.teaser.length > 0) {
    timeline.teaser.forEach((mediaId, index) => {
      const source = safeResolve(mediaId);
      if (!source) return;
      const zoomed = index % 2 === 1;
      const crop = fillsFrame(source.aspect, viewAspect, FILL_TOLERANCE);
      const punch = zoomed && crop ? punchFrame(source.focus, 1.12) : null;
      addShot({
        source,
        start: index * timeline.teaserShot,
        length: timeline.teaserShot,
        crop,
        scale: punch?.scale,
        offset: punch?.offset,
        filter: grade,
      });
    });
  }

  if (title) {
    const titleStart = timeline.teaserSeconds;
    const cover = safeResolve(design.coverMediaId);
    if (cover) {
      backdropClips.push({
        asset: mediaAsset(cover, 0),
        start: round(titleStart),
        length: round(timeline.titleSeconds),
        fit: "crop",
        filter: "darken",
        effect: cover.kind === "photo" ? "zoomInSlow" : undefined,
        transition: timeline.teaserSeconds > 0 ? { out: "fade" } : { out: "fade" },
      });
    }
    textClips.push(cardTextClip(title, titleStart + 0.15, timeline.titleSeconds - 0.3, orientation, scale, 64, "800", tone));
    if (timeline.teaserSeconds > 0) flashClips.push(flashClip(titleStart, orientation, scale));
  }

  let mediaIndex = 0;
  moments.forEach((moment, momentIndex) => {
    const settings = settingsById.get(moment.id);
    const start0 = timeline.starts[momentIndex] as number;
    const duration = timeline.durations[momentIndex] as number;
    const count = moment.mediaIds.length;
    const layout = resolveLayout(settings, count, stackEnabled);
    const transition = transitionFor(settings?.transition ?? "fade");
    const hasPrevious = momentIndex > 0 || timeline.introSeconds > 0;
    const sources = moment.mediaIds.map((mediaId) => resolve(mediaId));

    if (layout === "stack") {
      sources.forEach((source, index) => {
        const cell = cellSpec(orientation, count, index, scale);
        const offset = index * CELL_STAGGER;
        const lead = hasPrevious ? 0.25 : 0;
        const track = cellTracks[index] as Clip[];
        track.push({
          asset: mediaAsset(source, 0),
          start: round(start0 + offset - lead),
          length: round(duration - offset + lead),
          fit: "crop",
          width: cell.width,
          height: cell.height,
          position: cell.position,
          ...(grade ? { filter: grade } : {}),
          transition: { in: cell.transitionIn, out: "fade" },
        });
        mediaIndex += 1;
      });
    } else if (layout === "burst") {
      const each = duration / count;
      sources.forEach((source, index) => {
        const crop = fillsFrame(source.aspect, viewAspect, FILL_TOLERANCE);
        const zoomed = index % 2 === 1;
        const punch = zoomed && crop ? punchFrame(source.focus, 1.14) : null;
        const first = index === 0;
        const lead = first && transition && hasPrevious ? Math.min(CROSSFADE_SECONDS, each / 2) : 0;
        addShot({
          source,
          start: start0 + index * each - lead,
          length: each + lead,
          crop,
          scale: punch?.scale,
          offset: punch?.offset,
          filter: grade,
          transitionIn: first && transition ? transition.in : undefined,
        });
        mediaIndex += 1;
      });
    } else {
      const each = duration / Math.max(1, count);
      sources.forEach((source, index) => {
        const nominal = start0 + index * each;
        const overlap = transition && (hasPrevious || index > 0) ? Math.min(CROSSFADE_SECONDS, each / 2) : 0;
        const crop = fillsFrame(source.aspect, viewAspect, SINGLE_FILL_TOLERANCE);
        const splittable =
          settings?.punchIn === true &&
          source.kind === "photo" &&
          each >= MIN_SPLIT_SECONDS &&
          fillsFrame(source.aspect, viewAspect, FILL_TOLERANCE);

        const effect =
          settings?.transition === "zoom"
            ? "zoomIn"
            : transition && settings?.transition !== "slide"
              ? KEN_BURNS[mediaIndex % KEN_BURNS.length]
              : undefined;

        if (splittable) {
          const wide = Math.max(1.2, Math.round((each * 0.55) / timeline.beat) * timeline.beat);
          const wideLength = Math.min(wide, each - 0.8);
          const punch = punchFrame(source.focus, PUNCH_FACTOR);
          addShot({
            source,
            start: nominal - overlap,
            length: wideLength + overlap,
            crop: false,
            effect,
            filter: grade,
            transitionIn: transition?.in,
          });
          addShot({
            source,
            start: nominal + wideLength,
            length: each - wideLength,
            crop: true,
            scale: punch.scale,
            offset: punch.offset,
            filter: grade,
            transitionOut: transition?.out,
          });
        } else {
          addShot({
            source,
            start: nominal - overlap,
            length: each + overlap,
            crop,
            volume: videoVolume,
            effect,
            filter: grade,
            transitionIn: transition?.in,
            transitionOut: transition?.out,
          });
        }
        mediaIndex += 1;
      });
    }

    const narration = tidy(moment.narration);
    const headline = tidy(moment.headline ?? "");
    const style = settings?.textStyle ?? "caption";
    if (style !== "none") {
      const lead = Math.min(0.4, duration / 4);
      if (style === "headline" && headline) {
        const headlineLength = Math.min(2.4, Math.max(1.2, duration * 0.5));
        textClips.push(headlineClip(headline, start0 + 0.15, headlineLength, orientation, scale, tone));
        const captionStart = start0 + 0.15 + headlineLength + 0.1;
        const remaining = start0 + duration - 0.2 - captionStart;
        if (narration && remaining >= 2.2) {
          textClips.push(captionClip(narration, captionStart, remaining, orientation, scale));
        }
      } else if (narration) {
        textClips.push(captionClip(narration, start0 + lead, Math.max(0.5, duration - lead - 0.2), orientation, scale));
      }
    }

    if (settings?.flash && momentIndex > 0) flashClips.push(flashClip(start0, orientation, scale));
  });

  if (closing) {
    const closeStart = timeline.bodyEnd;
    const closeCover = safeResolve(design.coverMediaId) ?? safeResolve(moments[moments.length - 1]?.mediaIds[0]);
    if (closeCover) {
      backdropClips.push({
        asset: mediaAsset(closeCover, 0),
        start: round(closeStart),
        length: round(timeline.outroSeconds),
        fit: "crop",
        filter: "darken",
        effect: closeCover.kind === "photo" ? "zoomOutSlow" : undefined,
        transition: { in: "fade", out: "fade" },
      });
    }
    textClips.push(cardTextClip(closing, closeStart + 0.2, timeline.outroSeconds - 0.4, orientation, scale, 44, "600", tone));
    if (options.brandMarkUrl) {
      textClips.push({
        asset: { type: "image", src: options.brandMarkUrl },
        start: round(closeStart + 0.2),
        length: round(timeline.outroSeconds - 0.4),
        fit: "none",
        scale: orientation === "horizontal" ? 0.52 : 0.6,
        position: "center",
        offset: { x: 0, y: 0.16 },
        transition: { in: "fade", out: "fade" },
      });
    }
  }

  const cleaned = (clips: Clip[]): Clip[] =>
    clips.map((clip) => Object.fromEntries(Object.entries(clip).filter(([, value]) => value !== undefined)));
  const tracks: Array<{ clips: Clip[] }> = [
    { clips: flashClips },
    { clips: textClips },
    { clips: cellTracks[0] as Clip[] },
    { clips: cellTracks[1] as Clip[] },
    { clips: cellTracks[2] as Clip[] },
    { clips: foreground[0] },
    { clips: foreground[1] },
    { clips: background[0] },
    { clips: background[1] },
    { clips: backdropClips },
  ]
    .filter((track) => track.clips.length > 0)
    .map((track) => ({ clips: cleaned(track.clips) }));

  if (options.music) {
    const total = timeline.total;
    const known = options.music.durationSeconds;
    const overlap = 0.8;
    const clips: Clip[] = [];
    if (!known || known >= total) {
      clips.push({
        asset: { type: "audio", src: options.music.src, volume: musicVolume, effect: "fadeInFadeOut" },
        start: 0,
        length: round(total),
      });
    } else {
      let cursor = 0;
      while (cursor < total - 0.05 && clips.length < 8) {
        clips.push({
          asset: { type: "audio", src: options.music.src, volume: musicVolume, effect: "fadeInFadeOut" },
          start: round(cursor),
          length: round(Math.min(known, total - cursor)),
        });
        cursor += known - overlap;
      }
    }
    tracks.push({ clips });
  }

  return {
    edit: {
      timeline: { background: BLACK, tracks },
      output: { format: "mp4", resolution, aspectRatio: ASPECT_RATIO[orientation] },
    },
    totalSeconds: round(timeline.total),
  };
}
