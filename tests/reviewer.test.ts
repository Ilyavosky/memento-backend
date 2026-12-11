import { describe, expect, it } from "vitest";
import { reviewPlan } from "../src/agents/reviewer/reviewer.js";
import type { MediaAnalysisDoc, PlanDesign, PlanMoment } from "../src/db/mongo-types.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const AUDIO = "44444444-4444-4444-8444-444444444444";

function analysis(mediaId: string, kind: MediaAnalysisDoc["kind"], extra: Partial<MediaAnalysisDoc> = {}): MediaAnalysisDoc {
  return {
    workspaceId: "w",
    mediaId,
    jobId: "j",
    version: 1,
    kind,
    description: "d",
    capturedAt: { value: null, source: "unknown" },
    duplicateOfMediaId: null,
    tags: [],
    uncertainFields: [],
    model: { provider: "x", name: "y" },
    promptVersion: "v",
    createdAt: new Date(),
    expiresAt: new Date(),
    ...extra,
  };
}

function moment(id: string, mediaIds: string[], extra: Partial<PlanMoment> = {}): PlanMoment {
  return { id, title: "t", startsAt: null, mediaIds, narration: "texto", sources: [], uncertainFields: [], ...extra };
}

const design = (ids: string[], seconds = 4): PlanDesign => ({
  orientation: "vertical",
  coverMediaId: null,
  moments: ids.map((id) => ({ id, durationSeconds: seconds, transition: "fade" })),
});

const analyses = [analysis(A, "photo"), analysis(B, "video"), analysis(C, "photo", { duplicateOfMediaId: A }), analysis(AUDIO, "audio")];

describe("reviewPlan", () => {
  it("accepts a valid plan", () => {
    const result = reviewPlan({ moments: [moment("m1", [A]), moment("m2", [B])], design: design(["m1", "m2"]), analyses, maxDurationSeconds: 60 });
    expect(result.passed).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("rejects unknown, duplicate, non visual and repeated media", () => {
    const result = reviewPlan({
      moments: [moment("m1", [A, "99999999-9999-4999-8999-999999999999"]), moment("m2", [A, C, AUDIO])],
      design: design(["m1", "m2"]),
      analyses,
      maxDurationSeconds: 60,
    });
    expect(result.passed).toBe(false);
    expect(result.errors.some((error) => error.includes("inexistente"))).toBe(true);
    expect(result.errors.some((error) => error.includes("mas de un momento"))).toBe(true);
    expect(result.errors.filter((error) => error.includes("no es foto o video valido")).length).toBe(2);
  });

  it("rejects empty narration, missing design and unknown sources", () => {
    const result = reviewPlan({
      moments: [moment("m1", [A], { narration: "  ", sources: ["99999999-9999-4999-8999-999999999999"] })],
      design: design([]),
      analyses,
      maxDurationSeconds: 60,
    });
    expect(result.errors).toEqual(
      expect.arrayContaining([
        "El momento m1 no tiene narracion",
        "Falta el diseno del momento m1",
        expect.stringContaining("fuente inexistente"),
      ]),
    );
  });

  it("rejects plans that cannot fit the maximum duration", () => {
    const result = reviewPlan({ moments: [moment("m1", [A, B])], design: design(["m1"], 50), analyses, maxDurationSeconds: 3 });
    expect(result.passed).toBe(false);
    expect(result.errors.some((error) => error.includes("demasiados medios"))).toBe(true);
    expect(result.errors.some((error) => error.includes("supera el maximo"))).toBe(true);
  });

  it("warns about unused media and unmarked uncertainty", () => {
    const withUncertainty = [analysis(A, "photo", { uncertainFields: ["lugar"] }), analysis(B, "photo")];
    const result = reviewPlan({ moments: [moment("m1", [A])], design: design(["m1"]), analyses: withUncertainty, maxDurationSeconds: 60 });
    expect(result.passed).toBe(true);
    expect(result.warnings.length).toBe(2);
  });
});
