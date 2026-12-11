import { describe, expect, it } from "vitest";
import { normalizeDesign, readingSeconds } from "../src/agents/designer/designer.js";
import { buildEdit } from "../src/integrations/shotstack/edit.js";
import type { PlanMoment } from "../src/db/mongo-types.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

const moments: PlanMoment[] = [
  { id: "m1", title: "uno", startsAt: null, mediaIds: [A, B], narration: "Primera", sources: [], uncertainFields: [] },
  { id: "m2", title: "dos", startsAt: null, mediaIds: [C], narration: "Segunda", sources: [], uncertainFields: [] },
];

describe("normalizeDesign", () => {
  it("fills defaults when the model output is missing", () => {
    const design = normalizeDesign(null, moments, "vertical", 60);
    expect(design.moments).toEqual([
      { id: "m1", durationSeconds: 8, transition: "fade" },
      { id: "m2", durationSeconds: 4, transition: "fade" },
    ]);
    expect(design.coverMediaId).toBe(A);
  });

  it("clamps durations to the per-media range", () => {
    const design = normalizeDesign(
      {
        coverMediaId: C,
        moments: [
          { id: "m1", durationSeconds: 1, transition: "zoom" },
          { id: "m2", durationSeconds: 100, transition: "none" },
        ],
      },
      moments,
      "horizontal",
      120,
    );
    expect(design.moments[0]).toEqual({ id: "m1", durationSeconds: 4, transition: "zoom" });
    expect(design.moments[1]?.durationSeconds).toBe(8);
    expect(design.coverMediaId).toBe(C);
    expect(design.orientation).toBe("horizontal");
  });

  it("scales down to the maximum without going below the minimum", () => {
    const design = normalizeDesign(null, moments, "vertical", 8);
    const total = design.moments.reduce((sum, moment) => sum + moment.durationSeconds, 0);
    expect(total).toBeLessThanOrEqual(8.1);
    expect(design.moments[0]?.durationSeconds).toBeGreaterThanOrEqual(4);
    expect(design.moments[1]?.durationSeconds).toBeGreaterThanOrEqual(2);
  });

  it("raises the duration so the narration can be read", () => {
    const long: PlanMoment[] = [
      { id: "m1", title: "uno", startsAt: null, mediaIds: [A], narration: "x".repeat(102), sources: [], uncertainFields: [] },
    ];
    const design = normalizeDesign(null, long, "vertical", 60);
    expect(readingSeconds("x".repeat(102))).toBe(6.8);
    expect(design.moments[0]?.durationSeconds).toBe(6.8);
  });

  it("ignores a cover that is not part of the story", () => {
    const design = normalizeDesign({ coverMediaId: "99999999-9999-4999-8999-999999999999", moments: [] }, moments, "vertical", 60);
    expect(design.coverMediaId).toBe(A);
  });
});

describe("buildEdit", () => {
  const resolve = (id: string) => ({ kind: id === B ? ("video" as const) : ("photo" as const), src: `src:${id}` });
  const plain = normalizeDesign(null, moments, "vertical", 60);

  const clipsOf = (edit: ReturnType<typeof buildEdit>["edit"]) => edit.timeline.tracks.flatMap((track) => track.clips);
  const assetsOf = (edit: ReturnType<typeof buildEdit>["edit"], type: string) =>
    clipsOf(edit).filter((clip) => (clip.asset as { type: string }).type === type);

  it("lays out media and captions sequentially without intro or outro", () => {
    const { edit, totalSeconds } = buildEdit(moments, plain, resolve);
    const captions = assetsOf(edit, "rich-text");
    const videos = assetsOf(edit, "video");
    const foreground = assetsOf(edit, "image").filter((clip) => clip.fit === "contain");

    expect(totalSeconds).toBe(12);
    expect(foreground).toHaveLength(2);
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ start: 3.4, length: 4.6, fit: "crop", asset: { src: `src:${B}` } });
    expect(captions).toHaveLength(2);
    expect(captions[1]).toMatchObject({ asset: { type: "rich-text", text: "Segunda" } });
    expect(edit.output).toMatchObject({ format: "mp4", resolution: "hd", aspectRatio: "9:16" });
  });

  it("wraps captions inside a bounded box with a readable background", () => {
    const { edit } = buildEdit(moments, plain, resolve);
    const caption = assetsOf(edit, "rich-text")[0] as { asset: Record<string, unknown>; width: number; height: number };
    expect(caption.width).toBeLessThan(720);
    expect(caption.height).toBeGreaterThan(0);
    expect(caption.asset).toMatchObject({ background: { wrap: true }, align: { vertical: "bottom" } });
  });

  it("adds an intro card, a closing card and shifts the story", () => {
    const { edit, totalSeconds } = buildEdit(moments, plain, resolve, { title: "Mi historia", closingText: "Fin" });
    const texts = assetsOf(edit, "rich-text").map((clip) => (clip.asset as { text: string }).text);
    expect(texts[0]).toBe("Mi historia");
    expect(texts[texts.length - 1]).toBe("Fin");
    expect(totalSeconds).toBe(12 + 3 + 2.5);
    const backdrop = assetsOf(edit, "image").find((clip) => clip.filter === "darken");
    expect(backdrop).toMatchObject({ start: 0, length: 3, asset: { src: `src:${A}` } });
  });

  it("puts photos over a blurred copy and alternates lanes for crossfades", () => {
    const { edit } = buildEdit(moments, plain, resolve);
    const blurred = assetsOf(edit, "image").filter((clip) => clip.filter === "blur");
    expect(blurred).toHaveLength(2);
    const lanes = edit.timeline.tracks.map((track) => track.clips.length);
    expect(lanes.every((count) => count > 0)).toBe(true);
    const mediaStarts = clipsOf(edit)
      .filter((clip) => clip.fit === "contain" || (clip.asset as { type: string }).type === "video")
      .map((clip) => clip.start as number)
      .sort((a, b) => a - b);
    expect(mediaStarts[0]).toBe(0);
    expect(mediaStarts[1]).toBeCloseTo(3.4, 5);
  });

  it("adds a music track only when a source is given", () => {
    const without = buildEdit(moments, plain, resolve).edit;
    expect(assetsOf(without, "audio")).toHaveLength(0);
    const withMusic = buildEdit(moments, plain, resolve, { musicSrc: "https://x/m.mp3" }).edit;
    expect(assetsOf(withMusic, "audio")[0]).toMatchObject({
      start: 0,
      length: 12,
      asset: { src: "https://x/m.mp3", effect: "fadeInFadeOut" },
    });
  });

  it("maps transitions, effects and aspect ratios", () => {
    const design = normalizeDesign(
      { coverMediaId: null, moments: [{ id: "m1", durationSeconds: 6, transition: "zoom" }, { id: "m2", durationSeconds: 3, transition: "slide" }] },
      moments,
      "square",
      60,
    );
    const { edit } = buildEdit(moments, design, resolve, { resolution: "1080" });
    const foreground = assetsOf(edit, "image").filter((clip) => clip.fit === "contain");
    expect(foreground[0]).toMatchObject({ effect: "zoomIn", transition: { in: "fade", out: "fade" } });
    expect(foreground[1]).not.toHaveProperty("effect");
    expect(foreground[1]).toMatchObject({ transition: { in: "slideLeft", out: "slideLeft" } });
    expect(edit.output).toMatchObject({ aspectRatio: "1:1", resolution: "1080" });
  });

  it("makes a hard cut without overlap when the transition is none", () => {
    const design = normalizeDesign(
      { coverMediaId: null, moments: [{ id: "m1", durationSeconds: 8, transition: "fade" }, { id: "m2", durationSeconds: 4, transition: "none" }] },
      moments,
      "vertical",
      60,
    );
    const { edit } = buildEdit(moments, design, resolve);
    const last = assetsOf(edit, "image").filter((clip) => clip.fit === "contain")[1];
    expect(last).toMatchObject({ start: 8, length: 4 });
    expect(last).not.toHaveProperty("transition");
  });
});
