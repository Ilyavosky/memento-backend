import { env } from "../../config/env.js";
import { sleep } from "../../lib/pool.js";
import { GeminiError } from "./client.js";

export interface GeneratedMusic {
  bytes: Buffer;
  mimeType: string;
  extension: ".mp3" | ".wav";
  structure: string;
}

interface MusicResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string } }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
}

const MAX_ATTEMPTS = 2;
const TIMEOUT_MS = 240_000;

export function parseMusicResponse(json: MusicResponse): GeneratedMusic {
  if (json.promptFeedback?.blockReason) {
    throw new GeminiError(`Lyria bloqueo la solicitud: ${json.promptFeedback.blockReason}`, false);
  }
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const audio = parts.find((part) => part.inlineData?.data);
  if (!audio?.inlineData?.data) {
    const reason = json.candidates?.[0]?.finishReason;
    throw new GeminiError(`Lyria no devolvio audio${reason ? ` (${reason})` : ""}`, true);
  }
  const mimeType = audio.inlineData.mimeType ?? "audio/mpeg";
  const isWav = /wav/i.test(mimeType);
  return {
    bytes: Buffer.from(audio.inlineData.data, "base64"),
    mimeType: isWav ? "audio/wav" : "audio/mpeg",
    extension: isWav ? ".wav" : ".mp3",
    structure: parts
      .map((part) => part.text ?? "")
      .join("")
      .slice(0, 4000),
  };
}

async function callOnce(model: string, prompt: string): Promise<GeneratedMusic> {
  if (!env.GEMINI_API_KEY) throw new GeminiError("GEMINI_API_KEY no esta configurada", false);
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ["AUDIO", "TEXT"] },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    const body = await response.text();
    const quotaExceeded = response.status === 429 && /exceeded your current quota|quota exceeded|resource_exhausted|billing/i.test(body);
    const summary = body.replace(/\s+/g, " ").slice(0, 300);
    throw new GeminiError(
      `Lyria respondio ${response.status}: ${summary}`,
      !quotaExceeded && (response.status === 429 || response.status >= 500),
      quotaExceeded ? "quota_exceeded" : undefined,
    );
  }
  return parseMusicResponse((await response.json()) as MusicResponse);
}

export async function generateMusic(model: string, prompt: string): Promise<GeneratedMusic> {
  let lastError: Error = new GeminiError("Lyria no respondio", true);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await callOnce(model, prompt);
    } catch (err) {
      lastError = err as Error;
      if (err instanceof GeminiError && !err.retryable) throw err;
      if (attempt < MAX_ATTEMPTS) await sleep(2000);
    }
  }
  throw lastError;
}
