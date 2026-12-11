import { describe, expect, it } from "vitest";
import { geminiMimeType, resolveCapturedAt } from "../src/agents/curator/curator.js";

describe("resolveCapturedAt", () => {
  it("prefers the date given by the user", () => {
    const result = resolveCapturedAt({ captured_at: "2026-01-02T03:04:05.000Z" }, { capturedAt: { iso: "2020-01-01", confidence: 0.9 } });
    expect(result.source).toBe("user");
    expect(result.value?.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    expect(result.confidence).toBe(1);
  });

  it("uses the model date only with enough confidence", () => {
    expect(resolveCapturedAt({ captured_at: null }, { capturedAt: { iso: "2024-05-06", confidence: 0.8 } }).source).toBe("inferred");
    expect(resolveCapturedAt({ captured_at: null }, { capturedAt: { iso: "2024-05-06", confidence: 0.2 } })).toEqual({ value: null, source: "unknown" });
  });

  it("falls back to unknown for invalid dates", () => {
    expect(resolveCapturedAt({ captured_at: null }, { capturedAt: { iso: "no-date", confidence: 0.9 } })).toEqual({ value: null, source: "unknown" });
    expect(resolveCapturedAt({ captured_at: null }, null)).toEqual({ value: null, source: "unknown" });
  });
});

describe("geminiMimeType", () => {
  it("maps unsupported audio types", () => {
    expect(geminiMimeType("audio/mpeg")).toBe("audio/mp3");
    expect(geminiMimeType("audio/mp4")).toBe("audio/aac");
    expect(geminiMimeType("image/jpeg")).toBe("image/jpeg");
  });
});
