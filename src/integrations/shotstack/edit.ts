import type { PlanDesign, PlanMoment } from "../../db/mongo-types.js";
import type { Orientation } from "../../types/db.js";
import type { ShotstackEdit } from "./client.js";

export interface RenderSource {
  kind: "photo" | "video";
  src: string;
}

export type RenderResolution = "hd" | "1080";

export interface BuildEditOptions {
  title?: string;
  closingText?: string;
  musicSrc?: string;
  resolution?: RenderResolution;
}

type Clip = Record<string, unknown>;

export const ASPECT_RATIO: Record<Orientation, string> = {
  vertical: "9:16",
  horizontal: "16:9",
  square: "1:1",
};

export const INTRO_SECONDS = 3;
export const OUTRO_SECONDS = 2.5;
export const CROSSFADE_SECONDS = 0.6;
export const MUSIC_VOLUME = 0.28;

const VIEWPORT: Record<Orientation, { width: number; height: number }> = {
  vertical: { width: 720, height: 1280 },
  horizontal: { width: 1280, height: 720 },
  square: { width: 720, height: 720 },
};

const CAPTION_LAYOUT: Record<Orientation, { widthRatio: number; heightRatio: number; fontSize: number; lift: number }> = {
  vertical: { widthRatio: 0.86, heightRatio: 0.2, fontSize: 38, lift: 0.14 },
  horizontal: { widthRatio: 0.78, heightRatio: 0.24, fontSize: 36, lift: 0.08 },
  square: { widthRatio: 0.86, heightRatio: 0.28, fontSize: 34, lift: 0.08 },
};

const BLACK = "#000000";
const WHITE = "#ffffff";
const KEN_BURNS = ["zoomInSlow", "zoomOutSlow"] as const;

function transitionFor(kind: PlanDesign["moments"][number]["transition"]): Record<string, string> | undefined {
  switch (kind) {
    case "fade":
    case "zoom":
      return { in: "fade", out: "fade" };
    case "slide":
      return { in: "slideLeft", out: "slideLeft" };
    default:
      return undefined;
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function tidy(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function mediaAsset(source: RenderSource, muted: boolean): Record<string, unknown> {
  return source.kind === "photo"
    ? { type: "image", src: source.src }
    : { type: "video", src: source.src, volume: muted ? 0 : 1 };
}

function captionClip(text: string, start: number, length: number, orientation: Orientation, scale: number): Clip {
  const view = VIEWPORT[orientation];
  const layout = CAPTION_LAYOUT[orientation];
  return {
    asset: {
      type: "rich-text",
      text,
      font: { family: "Open Sans", size: Math.round(layout.fontSize * scale), weight: "600", color: WHITE },
      style: { lineHeight: 1.25 },
      stroke: { width: 1 * scale, color: BLACK, opacity: 0.6 },
      background: { color: BLACK, opacity: 0.5, borderRadius: 18 * scale, padding: Math.round(16 * scale), wrap: true },
      align: { horizontal: "center", vertical: "bottom" },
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

function cardTextClip(
  text: string,
  start: number,
  length: number,
  orientation: Orientation,
  scale: number,
  fontSize: number,
  weight: string,
): Clip {
  const view = VIEWPORT[orientation];
  return {
    asset: {
      type: "rich-text",
      text,
      font: { family: "Open Sans", size: Math.round(fontSize * scale), weight, color: WHITE },
      style: { lineHeight: 1.15 },
      shadow: { offsetX: 0, offsetY: 4 * scale, blur: 14 * scale, color: BLACK, opacity: 0.6 },
      align: { horizontal: "center", vertical: "middle" },
      animation: { preset: "fadeIn", duration: 1 },
    },
    start: round(start),
    length: round(length),
    width: Math.round(view.width * 0.84 * scale),
    height: Math.round(view.height * 0.4 * scale),
    position: "center",
    transition: { out: "fade" },
  };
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
  const title = tidy(options.title ?? "");
  const closing = tidy(options.closingText ?? "");

  const designById = new Map(design.moments.map((moment) => [moment.id, moment]));
  const textClips: Clip[] = [];
  const backdropClips: Clip[] = [];
  const foreground: [Clip[], Clip[]] = [[], []];
  const background: [Clip[], Clip[]] = [[], []];

  let cursor = 0;
  let mediaIndex = 0;

  if (title) {
    textClips.push(cardTextClip(title, 0.2, INTRO_SECONDS - 0.2, orientation, scale, 64, "800"));
    let cover: RenderSource | null = null;
    if (design.coverMediaId) {
      try {
        cover = resolve(design.coverMediaId);
      } catch {
        cover = null;
      }
    }
    if (cover) {
      backdropClips.push({
        asset: mediaAsset(cover, true),
        start: 0,
        length: INTRO_SECONDS,
        fit: "crop",
        filter: "darken",
        transition: { out: "fade" },
      });
    }
    cursor = INTRO_SECONDS;
  }

  for (const moment of moments) {
    const settings = designById.get(moment.id);
    const duration = settings?.durationSeconds ?? moment.mediaIds.length * 4;
    const each = duration / Math.max(1, moment.mediaIds.length);
    const transition = transitionFor(settings?.transition ?? "fade");

    moment.mediaIds.forEach((mediaId, index) => {
      const source = resolve(mediaId);
      const nominalStart = cursor + index * each;
      const overlap = transition && (mediaIndex > 0 || title) ? CROSSFADE_SECONDS : 0;
      const start = nominalStart - overlap;
      const length = each + overlap;
      const lane = mediaIndex % 2;

      const clip: Clip = {
        asset: mediaAsset(source, false),
        start: round(start),
        length: round(length),
        fit: source.kind === "photo" ? "contain" : "crop",
      };
      if (transition) clip.transition = transition;
      if (source.kind === "photo") {
        if (settings?.transition === "zoom") clip.effect = "zoomIn";
        else if (transition && settings?.transition !== "slide") clip.effect = KEN_BURNS[mediaIndex % KEN_BURNS.length];
      }
      foreground[lane]!.push(clip);

      if (source.kind === "photo") {
        background[lane]!.push({
          asset: mediaAsset(source, true),
          start: round(start),
          length: round(length),
          fit: "crop",
          filter: "blur",
          ...(transition ? { transition: { in: "fade", out: "fade" } } : {}),
        });
      }
      mediaIndex += 1;
    });

    const text = tidy(moment.narration);
    if (text) {
      const lead = Math.min(0.4, duration / 4);
      textClips.push(captionClip(text, cursor + lead, Math.max(0.5, duration - lead - 0.2), orientation, scale));
    }
    cursor += duration;
  }

  if (closing) {
    textClips.push(cardTextClip(closing, cursor + 0.2, OUTRO_SECONDS - 0.2, orientation, scale, 44, "600"));
    cursor += OUTRO_SECONDS;
  }

  const tracks: Array<{ clips: Clip[] }> = [
    { clips: textClips },
    { clips: foreground[0] },
    { clips: foreground[1] },
    { clips: background[0] },
    { clips: background[1] },
    { clips: backdropClips },
  ].filter((track) => track.clips.length > 0);

  if (options.musicSrc) {
    tracks.push({
      clips: [
        {
          asset: { type: "audio", src: options.musicSrc, volume: MUSIC_VOLUME, effect: "fadeInFadeOut" },
          start: 0,
          length: round(cursor),
        },
      ],
    });
  }

  return {
    edit: {
      timeline: { background: BLACK, tracks },
      output: { format: "mp4", resolution, aspectRatio: ASPECT_RATIO[orientation] },
    },
    totalSeconds: round(cursor),
  };
}
