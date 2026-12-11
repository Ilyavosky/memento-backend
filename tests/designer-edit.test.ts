import { describe, expect, it } from "vitest";
import { normalizeDesign, readingSeconds } from "../src/agents/designer/designer.js";
import { buildEdit, layoutTimeline, punchFrame, type RenderSource } from "../src/integrations/shotstack/edit.js";
import type { PlanDesign, PlanMoment } from "../src/db/mongo-types.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const E = "55555555-5555-4555-8555-555555555555";

const moments: PlanMoment[] = [
  { id: "m1", title: "uno", startsAt: null, mediaIds: [A, B], narration: "Primera", sources: [], uncertainFields: [] },
  { id: "m2", title: "dos", startsAt: null, mediaIds: [C], narration: "Segunda", sources: [], uncertainFields: [] },
];

describe("normalizeDesign without tempo", () => {
  it("fills defaults when the model output is missing", () => {
    const design = normalizeDesign(null, moments, "vertical", 60);
    expect(design.moments).toMatchObject([
      { id: "m1", durationSeconds: 8, transition: "fade", layout: "single", textStyle: "caption" },
      { id: "m2", durationSeconds: 4, transition: "fade", layout: "single", textStyle: "caption" },
    ]);
    expect(design.coverMediaId).toBe(A);
    expect(design.bpm).toBeUndefined();
    expect(design.teaserMediaIds).toBeUndefined();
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
    expect(design.moments[0]).toMatchObject({ id: "m1", durationSeconds: 4, transition: "zoom" });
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

describe("normalizeDesign on the beat", () => {
  const many: PlanMoment[] = [
    { id: "m1", title: "a", startsAt: null, mediaIds: [A], narration: "Abre", headline: "Todo empezo", sources: [], uncertainFields: [] },
    { id: "m2", title: "b", startsAt: null, mediaIds: [B, C, D], narration: "Fiesta", sources: [], uncertainFields: [] },
    { id: "m3", title: "c", startsAt: null, mediaIds: [E], narration: "Cierra", sources: [], uncertainFields: [] },
  ];

  it("snaps durations to whole beats", () => {
    const design = normalizeDesign(
      { coverMediaId: null, moments: [{ id: "m1", beats: 7, transition: "fade" }, { id: "m2", beats: 5, transition: "none", layout: "burst" }, { id: "m3", beats: 9, transition: "fade" }] },
      many,
      "vertical",
      60,
      { bpm: 120 },
    );
    expect(design.bpm).toBe(120);
    for (const moment of design.moments) expect((moment.durationSeconds / 0.5) % 1).toBeCloseTo(0, 5);
    expect(design.moments[0]?.durationSeconds).toBe(3.5);
    expect(design.moments[1]).toMatchObject({ layout: "burst", durationSeconds: 2.5, textStyle: "none" });
  });

  it("keeps a burst only where it is allowed and caps repeats", () => {
    const wide: PlanMoment[] = [
      { id: "m1", title: "a", startsAt: null, mediaIds: [A], narration: "x", sources: [], uncertainFields: [] },
      { id: "m2", title: "b", startsAt: null, mediaIds: [B, C, D], narration: "x", sources: [], uncertainFields: [] },
      { id: "m3", title: "c", startsAt: null, mediaIds: [A, B, C], narration: "x", sources: [], uncertainFields: [] },
      { id: "m4", title: "d", startsAt: null, mediaIds: [B, C, D], narration: "x", sources: [], uncertainFields: [] },
      { id: "m5", title: "e", startsAt: null, mediaIds: [E], narration: "x", sources: [], uncertainFields: [] },
    ];
    const design = normalizeDesign(
      {
        coverMediaId: null,
        moments: wide.map((moment) => ({ id: moment.id, beats: 6, transition: "none" as const, layout: "burst" as const, flash: true })),
      },
      wide,
      "vertical",
      60,
      { bpm: 100 },
    );
    expect(design.moments.map((moment) => moment.layout)).toEqual(["single", "burst", "burst", "single", "single"]);
    expect(design.moments[0]?.flash).toBe(false);
    expect(design.moments[4]?.flash).toBe(false);
  });

  it("falls back to single when stack or headline cannot be honoured", () => {
    const design = normalizeDesign(
      {
        coverMediaId: null,
        moments: [
          { id: "m1", beats: 6, transition: "fade", layout: "stack", textStyle: "headline", punchIn: true },
          { id: "m2", beats: 8, transition: "fade", layout: "stack", textStyle: "headline" },
          { id: "m3", beats: 6, transition: "fade", punchIn: true },
        ],
      },
      many,
      "vertical",
      60,
      { bpm: 120 },
    );
    expect(design.moments[0]).toMatchObject({ layout: "single", textStyle: "headline", punchIn: true });
    expect(design.moments[1]).toMatchObject({ layout: "stack", textStyle: "caption", punchIn: false });
  });

  it("trims whole beats when the budget is exceeded", () => {
    const design = normalizeDesign(
      { coverMediaId: null, moments: [{ id: "m1", beats: 30, transition: "fade" }, { id: "m2", beats: 30, transition: "fade" }, { id: "m3", beats: 30, transition: "fade" }] },
      many,
      "vertical",
      20,
      { bpm: 120 },
    );
    const total = design.moments.reduce((sum, moment) => sum + moment.durationSeconds, 0);
    expect(total).toBeLessThanOrEqual(20);
    for (const moment of design.moments) expect((moment.durationSeconds / 0.5) % 1).toBeCloseTo(0, 5);
  });

  it("chooses a teaser from the story and falls back to a spread", () => {
    const withTeaser = normalizeDesign({ coverMediaId: null, teaser: [C, A, "99999999-9999-4999-8999-999999999999"], moments: [] }, many, "vertical", 60, { bpm: 100 });
    expect(withTeaser.teaserMediaIds).toEqual([C, A]);
    const fallback = normalizeDesign(null, many, "vertical", 60, { bpm: 100 });
    expect(fallback.teaserMediaIds?.length).toBeGreaterThanOrEqual(2);
  });

  it("picks a color grade from the tone", () => {
    expect(normalizeDesign(null, many, "vertical", 60, { bpm: 100, tone: "nostalgic" }).grade).toBe("muted");
    expect(normalizeDesign(null, many, "vertical", 60, { bpm: 100, tone: "warm" }).grade).toBe("none");
  });
});

describe("layoutTimeline", () => {
  it("places the teaser and title on the grid before the story", () => {
    const design: PlanDesign = {
      orientation: "vertical",
      coverMediaId: A,
      bpm: 120,
      teaserMediaIds: [A, C],
      moments: [{ id: "m1", durationSeconds: 8, transition: "fade" }, { id: "m2", durationSeconds: 4, transition: "fade" }],
    };
    const layout = layoutTimeline(moments, design, { hasTitle: true, hasClosing: true });
    expect(layout.teaserSeconds).toBe(1);
    expect(layout.titleSeconds).toBe(3);
    expect(layout.starts).toEqual([4, 12]);
    expect(layout.bodyEnd).toBe(16);
    expect(layout.total).toBe(18.5);
  });

  it("skips the teaser without a title or tempo", () => {
    const design: PlanDesign = { orientation: "vertical", coverMediaId: A, teaserMediaIds: [A, C], moments: [] };
    expect(layoutTimeline(moments, design, { hasTitle: true, hasClosing: false }).teaser).toEqual([]);
  });
});

describe("punchFrame", () => {
  it("moves toward the subject without exposing edges", () => {
    const left = punchFrame({ x: 0.2, y: 0.3 }, 1.3);
    expect(left.offset.x).toBeGreaterThan(0);
    expect(left.offset.y).toBeLessThan(0);
    const extreme = punchFrame({ x: 0, y: 1 }, 1.3);
    expect(Math.abs(extreme.offset.x)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(extreme.offset.y)).toBeLessThanOrEqual(0.15);
    expect(punchFrame(undefined, 1.3).offset.x).toBe(0);
  });
});

describe("buildEdit", () => {
  const resolve = (id: string): RenderSource => ({ kind: id === B ? "video" : "photo", src: `src:${id}` });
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
    expect(caption.asset).toMatchObject({ background: { wrap: true }, align: { vertical: "middle" } });
  });

  it("adds an intro card, a closing card and shifts the story", () => {
    const { edit, totalSeconds } = buildEdit(moments, plain, resolve, { title: "Mi historia", closingText: "Fin" });
    const texts = assetsOf(edit, "rich-text").map((clip) => (clip.asset as { text: string }).text);
    expect(texts[0]).toBe("Mi historia");
    expect(texts[texts.length - 1]).toBe("Fin");
    expect(totalSeconds).toBe(12 + 3 + 2.5);
    const backdrop = assetsOf(edit, "image").find((clip) => clip.filter === "darken" && clip.start === 0);
    expect(backdrop).toMatchObject({ start: 0, length: 3, asset: { src: `src:${A}` } });
  });

  it("opens with a teaser burst and a flash into the title when there is tempo", () => {
    const design: PlanDesign = { ...plain, bpm: 120, teaserMediaIds: [A, C], coverMediaId: A };
    const { edit, totalSeconds } = buildEdit(moments, design, resolve, { title: "Mi historia" });
    const teaserShots = clipsOf(edit).filter((clip) => (clip.start as number) < 1 && (clip.asset as { type: string }).type === "image" && clip.filter !== "blur");
    expect(teaserShots.length).toBeGreaterThanOrEqual(2);
    expect(assetsOf(edit, "shape")).toHaveLength(1);
    expect(assetsOf(edit, "shape")[0]).toMatchObject({ start: 0.96 });
    expect(totalSeconds).toBe(12 + 1 + 3);
  });

  it("puts photos over a blurred copy and alternates lanes for crossfades", () => {
    const { edit } = buildEdit(moments, plain, resolve);
    const blurred = assetsOf(edit, "image").filter((clip) => clip.filter === "blur");
    expect(blurred).toHaveLength(2);
    const mediaStarts = clipsOf(edit)
      .filter((clip) => clip.fit === "contain" || (clip.asset as { type: string }).type === "video")
      .map((clip) => clip.start as number)
      .sort((a, b) => a - b);
    expect(mediaStarts[0]).toBe(0);
    expect(mediaStarts[1]).toBeCloseTo(3.4, 5);
  });

  it("fills the frame without blur when the photo matches the format", () => {
    const portrait = (id: string): RenderSource => ({ kind: "photo", src: `src:${id}`, aspect: 9 / 16 });
    const { edit } = buildEdit([moments[1] as PlanMoment], normalizeDesign(null, [moments[1] as PlanMoment], "vertical", 60), portrait);
    expect(assetsOf(edit, "image").filter((clip) => clip.filter === "blur")).toHaveLength(0);
    expect(assetsOf(edit, "image")[0]).toMatchObject({ fit: "crop" });
  });

  it("cuts in to a closer frame on the subject for a punch-in moment", () => {
    const single: PlanMoment[] = [moments[1] as PlanMoment];
    const design: PlanDesign = {
      orientation: "vertical",
      coverMediaId: C,
      bpm: 120,
      moments: [{ id: "m2", durationSeconds: 6, transition: "fade", layout: "single", punchIn: true }],
    };
    const portrait = (): RenderSource => ({ kind: "photo", src: "src:c", aspect: 3 / 4, focus: { x: 0.3, y: 0.3 } });
    const { edit } = buildEdit(single, design, portrait);
    const shots = assetsOf(edit, "image").filter((clip) => clip.filter !== "blur");
    expect(shots).toHaveLength(2);
    expect(shots[0]).toMatchObject({ fit: "contain", start: 0 });
    expect(shots[1]).toMatchObject({ fit: "crop", scale: 1.3 });
    expect((shots[1] as { offset: { x: number } }).offset.x).toBeGreaterThan(0);
    expect((shots[0] as { length: number }).length + (shots[1] as { length: number }).length).toBeCloseTo(6, 5);
  });

  it("stacks related media in panels and staggers their entrance", () => {
    const trio: PlanMoment[] = [{ id: "m1", title: "t", startsAt: null, mediaIds: [A, C, D], narration: "Juntos", sources: [], uncertainFields: [] }];
    const design: PlanDesign = {
      orientation: "vertical",
      coverMediaId: A,
      moments: [{ id: "m1", durationSeconds: 6, transition: "fade", layout: "stack" }],
    };
    const { edit } = buildEdit(trio, design, resolve);
    const cells = assetsOf(edit, "image").filter((clip) => clip.width !== undefined && (clip.asset as { type: string }).type === "image" && clip.position !== undefined && clip.height !== undefined && clip.fit === "crop" && clip.filter !== "blur");
    expect(cells).toHaveLength(3);
    expect(cells.map((cell) => cell.position)).toEqual(["top", "center", "bottom"]);
    expect(cells[0]).toMatchObject({ width: 720, height: 427 });
    expect((cells[1]?.start as number) - (cells[0]?.start as number)).toBeCloseTo(0.18, 5);
  });

  it("treats a stack as single when the layout is disabled", () => {
    const pair: PlanMoment[] = [{ id: "m1", title: "t", startsAt: null, mediaIds: [A, C], narration: "Juntos", sources: [], uncertainFields: [] }];
    const design: PlanDesign = {
      orientation: "vertical",
      coverMediaId: A,
      moments: [{ id: "m1", durationSeconds: 8, transition: "fade", layout: "stack" }],
    };
    const { edit } = buildEdit(pair, design, resolve, { stackLayout: false });
    expect(assetsOf(edit, "image").filter((clip) => clip.position !== undefined)).toHaveLength(0);
  });

  it("cuts a burst into one shot per media with hard cuts", () => {
    const trio: PlanMoment[] = [{ id: "m1", title: "t", startsAt: null, mediaIds: [A, C, D], narration: "Fiesta", sources: [], uncertainFields: [] }];
    const design: PlanDesign = {
      orientation: "vertical",
      coverMediaId: A,
      bpm: 120,
      moments: [{ id: "m1", durationSeconds: 1.5, transition: "none", layout: "burst", textStyle: "none" }],
    };
    const { edit, totalSeconds } = buildEdit(trio, design, resolve);
    const shots = assetsOf(edit, "image").filter((clip) => clip.filter !== "blur");
    expect(shots).toHaveLength(3);
    expect(shots.map((shot) => shot.length)).toEqual([0.5, 0.5, 0.5]);
    expect(shots.every((shot) => shot.transition === undefined)).toBe(true);
    expect(assetsOf(edit, "rich-text")).toHaveLength(0);
    expect(totalSeconds).toBe(1.5);
  });

  it("shows a headline first and the caption after it, and a flash at the cut", () => {
    const long: PlanMoment[] = [
      { id: "m1", title: "t", startsAt: null, mediaIds: [A], narration: "Abre", sources: [], uncertainFields: [] },
      { id: "m2", title: "t", startsAt: null, mediaIds: [C], narration: "Llegamos con las mochilas aun puestas", headline: "Todo empezo aqui", sources: [], uncertainFields: [] },
    ];
    const design: PlanDesign = {
      orientation: "vertical",
      coverMediaId: A,
      moments: [
        { id: "m1", durationSeconds: 4, transition: "fade" },
        { id: "m2", durationSeconds: 8, transition: "wipe", textStyle: "headline", flash: true },
      ],
    };
    const { edit } = buildEdit(long, design, resolve);
    const texts = assetsOf(edit, "rich-text").map((clip) => (clip.asset as { text: string }).text);
    expect(texts).toEqual(["Abre", "TODO EMPEZO AQUI", "Llegamos con las mochilas aun puestas"]);
    expect(assetsOf(edit, "shape")[0]).toMatchObject({ start: 3.96 });
    const wiped = clipsOf(edit).find((clip) => (clip.transition as { in?: string } | undefined)?.in === "wipeLeft");
    expect(wiped).toBeDefined();
  });

  it("applies the color grade to the story media", () => {
    const { edit } = buildEdit(moments, { ...plain, grade: "muted" }, resolve);
    expect(clipsOf(edit).filter((clip) => clip.filter === "muted").length).toBeGreaterThanOrEqual(2);
  });

  it("adds a music track only when a source is given and lowers video sound under it", () => {
    const without = buildEdit(moments, plain, resolve).edit;
    expect(assetsOf(without, "audio")).toHaveLength(0);
    expect(assetsOf(without, "video")[0]).toMatchObject({ asset: { volume: 1 } });
    const withMusic = buildEdit(moments, plain, resolve, { music: { src: "https://x/m.mp3", durationSeconds: 90 } }).edit;
    expect(assetsOf(withMusic, "audio")[0]).toMatchObject({
      start: 0,
      length: 12,
      asset: { src: "https://x/m.mp3", effect: "fadeInFadeOut", volume: 0.35 },
    });
    expect(assetsOf(withMusic, "video")[0]).toMatchObject({ asset: { volume: 0.5 } });
  });

  it("loops a short music track to cover the whole video", () => {
    const { edit } = buildEdit(moments, plain, resolve, { music: { src: "https://x/m.mp3", durationSeconds: 5 } });
    const tracks = assetsOf(edit, "audio");
    expect(tracks.length).toBeGreaterThanOrEqual(3);
    const last = tracks[tracks.length - 1] as { start: number; length: number };
    expect(last.start + last.length).toBeGreaterThanOrEqual(12 - 0.01);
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
    expect(foreground[0]).toMatchObject({ effect: "zoomIn", transition: { in: "zoom", out: "fade" } });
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

  it("never leaves undefined properties in a clip", () => {
    const design: PlanDesign = { ...plain, bpm: 120, teaserMediaIds: [A, C], grade: "boost" };
    const { edit } = buildEdit(moments, design, resolve, { title: "T", closingText: "F", music: { src: "m" } });
    expect(JSON.stringify(edit)).not.toContain("undefined");
    for (const clip of clipsOf(edit)) {
      for (const value of Object.values(clip)) expect(value).not.toBeUndefined();
    }
  });
});
