import { describe, expect, it } from "vitest";
import { normalizeDesign } from "../src/agents/designer/designer.js";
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

  it("ignores a cover that is not part of the story", () => {
    const design = normalizeDesign({ coverMediaId: "99999999-9999-4999-8999-999999999999", moments: [] }, moments, "vertical", 60);
    expect(design.coverMediaId).toBe(A);
  });
});

describe("buildEdit", () => {
  const resolve = (id: string) => ({ kind: id === B ? ("video" as const) : ("photo" as const), src: `src:${id}` });

  it("lays out media and captions sequentially", () => {
    const design = normalizeDesign(null, moments, "vertical", 60);
    const { edit, totalSeconds } = buildEdit(moments, design, resolve);
    const [captions, media] = edit.timeline.tracks;

    expect(totalSeconds).toBe(12);
    expect(media?.clips).toHaveLength(3);
    expect(media?.clips[0]).toMatchObject({ start: 0, length: 4, asset: { type: "image", src: `src:${A}` } });
    expect(media?.clips[1]).toMatchObject({ start: 4, length: 4, asset: { type: "video", src: `src:${B}` } });
    expect(media?.clips[2]).toMatchObject({ start: 8, length: 4 });
    expect(captions?.clips).toHaveLength(2);
    expect(captions?.clips[1]).toMatchObject({ start: 8, length: 4, asset: { type: "title", text: "Segunda" } });
    expect(edit.output).toMatchObject({ format: "mp4", aspectRatio: "9:16" });
  });

  it("maps transitions and aspect ratios", () => {
    const design = normalizeDesign(
      { coverMediaId: null, moments: [{ id: "m1", durationSeconds: 6, transition: "zoom" }, { id: "m2", durationSeconds: 3, transition: "slide" }] },
      moments,
      "square",
      60,
    );
    const { edit } = buildEdit(moments, design, resolve);
    const clips = edit.timeline.tracks[1]?.clips ?? [];
    expect(clips[0]).toMatchObject({ effect: "zoomIn", transition: { in: "fade", out: "fade" } });
    expect(clips[1]).not.toHaveProperty("effect");
    expect(clips[2]).toMatchObject({ transition: { in: "slideLeft", out: "slideLeft" } });
    expect(edit.output).toMatchObject({ aspectRatio: "1:1" });
  });
});
