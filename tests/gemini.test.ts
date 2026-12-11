import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { extractJson, generateJson, GeminiError } from "../src/integrations/gemini/client.js";

const schema = z.object({ ok: z.boolean() });

function reply(text: string, status = 200) {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    }),
    { status },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("extractJson", () => {
  it("accepts fenced json", () => {
    expect(extractJson('```json\n{"ok":true}\n```')).toEqual({ ok: true });
  });
});

describe("generateJson", () => {
  it("returns validated data and token usage", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply('{"ok":true}'));
    const result = await generateJson({ system: "s", parts: [{ text: "p" }], schema });
    expect(result.data).toEqual({ ok: true });
    expect(result.usage).toEqual({ input: 10, output: 5 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(":generateContent");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("gemini-test-key");
  });

  it("repairs an invalid answer on the next attempt", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply('{"ok":"no"}'))
      .mockResolvedValueOnce(reply('{"ok":true}'));
    const promise = generateJson({ system: "s", parts: [{ text: "p" }], schema });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.data.ok).toBe(true);
    expect(result.usage.input).toBe(20);
    const secondBody = JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string);
    expect(JSON.stringify(secondBody.contents[0].parts)).toContain("no cumplio el formato");
  });

  it("retries on rate limits", async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("slow down", { status: 429 }))
      .mockResolvedValueOnce(reply('{"ok":true}'));
    const promise = generateJson({ system: "s", parts: [{ text: "p" }], schema });
    await vi.runAllTimersAsync();
    expect((await promise).data.ok).toBe(true);
  });

  it("does not retry client errors", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("bad key", { status: 400 }));
    await expect(generateJson({ system: "s", parts: [{ text: "p" }], schema })).rejects.toBeInstanceOf(GeminiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up after repeated invalid answers", async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply("not json"));
    const promise = generateJson({ system: "s", parts: [{ text: "p" }], schema });
    const assertion = expect(promise).rejects.toThrow();
    await vi.runAllTimersAsync();
    await assertion;
  });
});
