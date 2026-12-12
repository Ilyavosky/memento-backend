import { env } from "../../config/env.js";

export interface GeneratedStabilityMusic {
  bytes: Buffer;
  mimeType: string;
  extension: ".mp3" | ".wav";
  structure: string;
}

const MAX_DURATION_SECONDS = 180;

export async function generateStabilityMusic(prompt: string, requestedSeconds: number): Promise<GeneratedStabilityMusic> {
  if (!env.STABILITY_API_KEY) throw new Error("STABILITY_API_KEY no esta configurada");

  const form = new FormData();
  form.set("model", "stable-audio-2.5");
  form.set("prompt", prompt.slice(0, 4000));
  form.set("duration", String(Math.min(MAX_DURATION_SECONDS, Math.max(1, Math.round(requestedSeconds)))));
  form.set("output_format", "mp3");

  const response = await fetch("https://api.stability.ai/v2beta/audio/stable-audio-2/text-to-audio", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.STABILITY_API_KEY}`,
      Accept: "audio/*",
    },
    body: form,
    signal: AbortSignal.timeout(240_000),
  });

  if (!response.ok) {
    const body = (await response.text()).replace(/\s+/g, " ").slice(0, 400);
    throw new Error(`Stable Audio respondio ${response.status}: ${body}`);
  }

  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "audio/mpeg";
  const isWav = /wav/i.test(contentType);
  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    mimeType: isWav ? "audio/wav" : "audio/mpeg",
    extension: isWav ? ".wav" : ".mp3",
    structure: "",
  };
}
