import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import type { PlanVoiceover, StoryPlanDoc } from "../../db/mongo-types.js";
import { headObject, putObject } from "../../integrations/storage/r2.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { Tone } from "../../types/db.js";

export const VOICE_PROMPT_VERSION = "voiceover-gemini-tts-v1";

const VOICE_BY_TONE: Record<Tone, { voiceName: string; stylePrompt: string }> = {
  warm: { voiceName: "Aoede", stylePrompt: "Lee en español latinoamericano con voz cálida, cercana y emotiva, como contando un recuerdo querido:" },
  funny: { voiceName: "Puck", stylePrompt: "Lee en español latinoamericano con voz alegre, juguetona y chispeante, con sonrisa en la voz:" },
  nostalgic: { voiceName: "Leda", stylePrompt: "Lee en español latinoamericano con voz serena, nostálgica y suave, pausada y cinematográfica:" },
  epic: { voiceName: "Fenrir", stylePrompt: "Lee en español latinoamericano con voz enérgica, inspiradora y épica de documental:" },
  minimal: { voiceName: "Kore", stylePrompt: "Lee en español latinoamericano con voz limpia, calmada y natural:" },
};

function pcm16ToWav(pcm: Buffer, sampleRate = 24000, channels = 1, bitsPerSample = 16): Buffer {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function parseSampleRate(mimeType: string): number {
  const match = mimeType.match(/rate=(\d+)/i);
  return match ? Number(match[1]) || 24000 : 24000;
}

interface TtsResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> };
  }>;
}

async function synthesizeLine(text: string, tone: Tone): Promise<{ wav: Buffer; durationSeconds: number; voice: string }> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY no configurada");
  const config = VOICE_BY_TONE[tone];
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.VOICE_MODEL)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: `${config.stylePrompt} "${text}"` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: config.voiceName },
            },
          },
        },
      }),
      signal: AbortSignal.timeout(45_000),
    },
  );
  if (!response.ok) {
    const body = (await response.text()).slice(0, 240);
    throw new Error(`Gemini TTS (${response.status}): ${body}`);
  }
  const json = (await response.json()) as TtsResponse;
  const part = json.candidates?.[0]?.content?.parts?.find((item) => item.inlineData?.data);
  if (!part?.inlineData?.data) throw new Error("Gemini TTS no devolvió audio");

  const rawBytes = Buffer.from(part.inlineData.data, "base64");
  const mime = part.inlineData.mimeType ?? "audio/L16;codec=pcm;rate=24000";
  if (/wav/i.test(mime)) {
    const durationSeconds = Math.max(0.5, Math.round(((rawBytes.length - 44) / (24000 * 2)) * 10) / 10);
    return { wav: rawBytes, durationSeconds, voice: config.voiceName };
  }
  const rate = parseSampleRate(mime);
  const wav = pcm16ToWav(rawBytes, rate, 1, 16);
  const durationSeconds = Math.max(0.5, Math.round((rawBytes.length / (rate * 2)) * 10) / 10);
  return { wav, durationSeconds, voice: config.voiceName };
}

export async function ensureVoiceovers(ctx: JobContext, plan: StoryPlanDoc): Promise<PlanVoiceover[]> {
  if (!env.VOICEOVER_ENABLED || !env.GEMINI_API_KEY) return [];

  const existing = plan.design.voiceovers ?? [];
  if (existing.length > 0) {
    const allPresent = await Promise.all(existing.map((item) => headObject(item.r2Key)));
    if (allPresent.every(Boolean)) return existing;
  }

  return runAgent(
    ctx,
    {
      agent: "narrator",
      model: { provider: "google", name: env.VOICE_MODEL },
      promptVersion: VOICE_PROMPT_VERSION,
      startMessage: "Grabando narración en voz expresiva para los capítulos",
    },
    async () => {
      const results: PlanVoiceover[] = [];
      let failures = 0;

      for (const moment of plan.moments) {
        const designMoment = plan.design.moments.find((item) => item.id === moment.id);
        const text = moment.narration.trim();
        if (!text || designMoment?.layout === "burst") continue;
        try {
          const synth = await synthesizeLine(text, plan.tone);
          const r2Key = `workspaces/${ctx.workspace.id}/voice/${randomUUID()}.wav`;
          await putObject(r2Key, synth.wav, "audio/wav");
          results.push({
            momentId: moment.id,
            r2Key,
            durationSeconds: synth.durationSeconds,
            voice: synth.voice,
          });
        } catch (err) {
          failures += 1;
          console.warn("voiceover skipped for moment", moment.id, err instanceof Error ? err.message : err);
          if (failures >= 2 && results.length === 0) break;
        }
      }

      if (results.length === 0) {
        return {
          value: [],
          skipped: true,
          output: { generated: 0, failures },
          doneMessage: "Narración en voz omitida (se usará subtítulos cinéticos y banda sonora)",
        };
      }

      return {
        value: results,
        inputRefs: results.map((item) => item.momentId),
        output: { generated: results.length, voice: results[0]?.voice ?? null },
        doneMessage: `Voz en off grabada para ${results.length} capítulos`,
      };
    },
  );
}
