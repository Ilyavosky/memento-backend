import { describe, expect, it } from "vitest";
import { buildMusicPrompt, fallbackBrief } from "../src/agents/composer/composer.js";
import { parseMusicResponse } from "../src/integrations/gemini/music.js";
import { GeminiError } from "../src/integrations/gemini/client.js";
import type { PlanDesign, PlanMoment } from "../src/db/mongo-types.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

const moments: PlanMoment[] = [
  { id: "m1", title: "uno", startsAt: null, mediaIds: [A], narration: "Primera", sources: [], uncertainFields: [] },
  { id: "m2", title: "dos", startsAt: null, mediaIds: [B], narration: "Segunda", sources: [], uncertainFields: [] },
];

const design: PlanDesign = {
  orientation: "vertical",
  coverMediaId: A,
  bpm: 100,
  teaserMediaIds: [A, B],
  moments: [
    { id: "m1", durationSeconds: 12, transition: "fade" },
    { id: "m2", durationSeconds: 9.6, transition: "fade" },
  ],
};

describe("fallbackBrief", () => {
  it("keeps the tempo inside the tone range and never asks for vocals", () => {
    for (const tone of ["warm", "funny", "nostalgic", "epic", "minimal"] as const) {
      const brief = fallbackBrief(tone, null);
      expect(brief.bpm).toBeGreaterThanOrEqual(55);
      expect(brief.bpm).toBeLessThanOrEqual(150);
      expect(brief.vocals).toBe(false);
      expect(brief.arc.map((step) => step.section)).toEqual(["intro", "build", "peak", "outro"]);
    }
    expect(fallbackBrief("epic", "algo como un viaje").userRequest).toBe("algo como un viaje");
  });
});

describe("buildMusicPrompt", () => {
  const brief = { ...fallbackBrief("warm", "quiero algo tipo road trip"), bpm: 100 };

  it("asks for the exact length, tempo and an instrumental track", () => {
    const { prompt, totalSeconds } = buildMusicPrompt(brief, moments, design, "Nuestro viaje", { hasClosing: true });
    expect(totalSeconds).toBe(29);
    expect(prompt).toContain(`${totalSeconds}-second instrumental soundtrack`);
    expect(prompt).toContain("exactly 100 BPM");
    expect(prompt).toContain("Instrumental only, no vocals");
    expect(prompt).toContain("quiero algo tipo road trip");
    expect(prompt).toContain("Nuestro viaje");
  });

  it("describes four timed sections that end at the total duration", () => {
    const { prompt, totalSeconds } = buildMusicPrompt(brief, moments, design, "Titulo", { hasClosing: true });
    const sections = prompt.split("\n").filter((line) => /^\[\d+:\d{2} - \d+:\d{2}\]/.test(line));
    expect(sections).toHaveLength(4);
    expect(sections[0]).toMatch(/^\[0:00 - /);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = String(totalSeconds % 60).padStart(2, "0");
    expect(sections[3]).toContain(`- ${minutes}:${seconds}]`);
    expect(sections.map((line) => line.split("] ")[1]?.split(":")[0])).toEqual(["Intro", "Build", "Peak", "Outro"]);
  });

  it("allows vocals only when the brief says so", () => {
    const { prompt } = buildMusicPrompt({ ...brief, vocals: true }, moments, design, "T", { hasClosing: true });
    expect(prompt).not.toContain("Instrumental only");
    expect(prompt).toContain("Vocals in Spanish");
  });
});

describe("parseMusicResponse", () => {
  const data = Buffer.from("ID3audio").toString("base64");

  it("finds the audio part wherever it is and keeps the structure text", () => {
    const result = parseMusicResponse({
      candidates: [{ content: { parts: [{ text: "[0:00] Intro" }, { inlineData: { mimeType: "audio/mpeg", data } }] } }],
    });
    expect(result.extension).toBe(".mp3");
    expect(result.bytes.toString()).toBe("ID3audio");
    expect(result.structure).toContain("Intro");
  });

  it("detects wav and defaults to mp3 when the mime type is missing", () => {
    expect(parseMusicResponse({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data } }] } }] }).extension).toBe(".wav");
    expect(parseMusicResponse({ candidates: [{ content: { parts: [{ inlineData: { data } }] } }] }).mimeType).toBe("audio/mpeg");
  });

  it("fails clearly when there is no audio or the prompt was blocked", () => {
    expect(() => parseMusicResponse({ candidates: [{ content: { parts: [{ text: "solo letra" }] }, finishReason: "SAFETY" }] })).toThrow(/no devolvio audio \(SAFETY\)/);
    try {
      parseMusicResponse({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } });
    } catch (err) {
      expect(err).toBeInstanceOf(GeminiError);
      expect((err as GeminiError).retryable).toBe(false);
    }
  });
});
