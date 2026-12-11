import type { PlanDesign, PlanMoment } from "../../db/mongo-types.js";
import type { Orientation } from "../../types/db.js";
import type { ShotstackEdit } from "./client.js";

export interface RenderSource {
  kind: "photo" | "video";
  src: string;
}

export const ASPECT_RATIO: Record<Orientation, string> = {
  vertical: "9:16",
  horizontal: "16:9",
  square: "1:1",
};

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

export function buildEdit(
  moments: PlanMoment[],
  design: PlanDesign,
  resolve: (mediaId: string) => RenderSource,
): { edit: ShotstackEdit; totalSeconds: number } {
  const mediaClips: Array<Record<string, unknown>> = [];
  const captionClips: Array<Record<string, unknown>> = [];
  const designById = new Map(design.moments.map((moment) => [moment.id, moment]));
  let cursor = 0;

  for (const moment of moments) {
    const settings = designById.get(moment.id);
    const duration = settings?.durationSeconds ?? moment.mediaIds.length * 4;
    const each = duration / Math.max(1, moment.mediaIds.length);
    const transition = transitionFor(settings?.transition ?? "fade");

    moment.mediaIds.forEach((mediaId, index) => {
      const source = resolve(mediaId);
      const clip: Record<string, unknown> = {
        asset:
          source.kind === "photo"
            ? { type: "image", src: source.src }
            : { type: "video", src: source.src, volume: 1 },
        start: round(cursor + index * each),
        length: round(each),
        fit: "crop",
      };
      if (transition) clip.transition = transition;
      if (source.kind === "photo" && settings?.transition === "zoom") clip.effect = "zoomIn";
      mediaClips.push(clip);
    });

    if (moment.narration.trim()) {
      captionClips.push({
        asset: {
          type: "title",
          text: moment.narration,
          style: "subtitle",
          size: "x-small",
          position: "bottom",
        },
        start: round(cursor),
        length: round(duration),
        transition: { in: "fade", out: "fade" },
      });
    }
    cursor += duration;
  }

  return {
    edit: {
      timeline: {
        background: "#000000",
        tracks: [{ clips: captionClips }, { clips: mediaClips }],
      },
      output: { format: "mp4", resolution: "hd", aspectRatio: ASPECT_RATIO[design.orientation] },
    },
    totalSeconds: round(cursor),
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
