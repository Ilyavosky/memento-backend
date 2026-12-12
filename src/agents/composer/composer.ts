import { randomUUID } from "node:crypto";
import { parseBuffer } from "music-metadata";
import { z } from "zod";
import { env } from "../../config/env.js";
import { storyPlans } from "../../db/repositories.js";
import type { MusicBrief, PlanDesign, PlanMoment, PlanMusic, StoryPlanDoc } from "../../db/mongo-types.js";
import { generateJson } from "../../integrations/gemini/client.js";
import { generateMusic } from "../../integrations/gemini/music.js";
import { GeminiError } from "../../integrations/gemini/client.js";
import { generateStabilityMusic } from "../../integrations/stability/music.js";
import { layoutTimeline } from "../../integrations/shotstack/edit.js";
import { headObject, putObject } from "../../integrations/storage/r2.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { Tone } from "../../types/db.js";

export const COMPOSER_PROMPT_VERSION = "composer-v1";
export const LYRIA_PROMPT_VERSION = "lyria-prompt-v1";

const briefSchema = z.object({
  genre: z.string().min(2).max(120),
  mood: z.string().min(2).max(120),
  bpm: z.number().int().min(55).max(150),
  key: z.string().min(2).max(30),
  instruments: z.array(z.string().min(1).max(60)).min(2).max(7),
  arc: z
    .array(z.object({ section: z.enum(["intro", "build", "peak", "outro"]), description: z.string().min(5).max(240) }))
    .min(4)
    .max(4),
  avoid: z.array(z.string().min(1).max(80)).max(6),
  vocals: z.boolean(),
});

const TONE_PALETTE: Record<Tone, { genre: string; mood: string; bpm: number; key: string; instruments: string[] }> = {
  warm: {
    genre: "acoustic indie-folk",
    mood: "warm, affectionate, hopeful",
    bpm: 96,
    key: "G major",
    instruments: ["fingerpicked acoustic guitar", "warm felt piano", "soft brushed drums", "light string pad"],
  },
  funny: {
    genre: "playful pop-funk",
    mood: "bouncy, cheeky, lighthearted",
    bpm: 118,
    key: "C major",
    instruments: ["ukulele", "pizzicato strings", "finger-snaps and claps", "bouncy bass", "glockenspiel"],
  },
  nostalgic: {
    genre: "dreamy lo-fi ambient",
    mood: "nostalgic, tender, bittersweet",
    bpm: 78,
    key: "A minor",
    instruments: ["Rhodes electric piano", "soft tape-warm pads", "muted nylon guitar", "gentle vinyl texture"],
  },
  epic: {
    genre: "cinematic orchestral-electronic",
    mood: "triumphant, adventurous, soaring",
    bpm: 126,
    key: "D major",
    instruments: ["driving taiko-style percussion", "string ostinato", "brass swells", "synth arpeggio", "risers"],
  },
  minimal: {
    genre: "minimal ambient piano",
    mood: "calm, spacious, contemplative",
    bpm: 66,
    key: "E minor",
    instruments: ["solo felt piano", "sparse sustained pad", "very soft sub bass"],
  },
};

export function fallbackBrief(tone: Tone, userRequest: string | null): MusicBrief {
  const palette = TONE_PALETTE[tone];
  return {
    ...palette,
    arc: [
      { section: "intro", description: "Sparse and inviting, a simple motif enters on the first beat." },
      { section: "build", description: "Rhythm section joins, the motif repeats with more layers and gentle lift." },
      { section: "peak", description: "Fullest and brightest moment, all instruments playing, strongest melodic phrase." },
      { section: "outro", description: "Thins out, the motif resolves on a warm final chord that rings and fades." },
    ],
    avoid: ["abrupt endings", "harsh high frequencies", "dissonant clusters"],
    vocals: false,
    userRequest,
  };
}

const COMPOSER_SYSTEM = `You are the Composer agent of a collaborative memory app. You write the music brief that an AI music model will turn into the soundtrack of a short personal video, the way a music supervisor briefs a composer for a documentary or an event film.

HOW TO BRIEF
- Everything is written in English, in the vocabulary of music production: genre, mood, tempo, key, instrumentation, dynamics, density, texture.
- If the user's request is provided, it has the highest priority for genre, mood, instruments and energy. Interpret it generously and professionally (for example "something like a road trip" becomes sunny indie-rock with driving drums). Keep the tempo inside a sensible range for the story even if the user names a different one.
- Otherwise choose from the story: the tone of the workspace, what the moments describe, how emotional or lively they are.
- Tempo (bpm): nostalgic 70 to 88, minimal 60 to 76, warm 88 to 104, funny 108 to 124, epic 118 to 136. The editor cuts to this tempo, so pick a steady, danceable-or-walkable value and keep it constant through the track.
- Choose a key that fits the mood (major for warm and bright, minor for nostalgic and tender).
- instruments: 3 to 6 concrete instruments or sounds. Avoid vague words like "nice synths".
- arc: exactly four entries, in order intro, build, peak, outro. Each is one concrete direction about dynamics and instrumentation (what enters, what leaves, how dense), 10 to 30 words. The outro must resolve to a clear, warm ending.
- avoid: 3 to 6 things to keep out (for example "abrupt endings", "harsh cymbals", "heavy bass drops", "cheesy stock-music clichés").
- Never name real artists, bands, songs or albums, and never ask for a specific person's voice. Describe the style instead.
- vocals: false unless the user explicitly asks for lyrics, singing or a song with vocals.
Return only JSON: {"genre": string, "mood": string, "bpm": number, "key": string, "instruments": string[], "arc": [{"section": "intro"|"build"|"peak"|"outro", "description": string}], "avoid": string[], "vocals": boolean}`;

export interface ComposerInput {
  title: string;
  moments: PlanMoment[];
  userRequest: string | null;
}

export async function runComposer(ctx: JobContext, input: ComposerInput): Promise<MusicBrief> {
  return runAgent(
    ctx,
    {
      agent: "designer",
      model: { provider: "google", name: env.GEMINI_MODEL },
      promptVersion: COMPOSER_PROMPT_VERSION,
      startMessage: "Componiendo la direccion musical",
    },
    async () => {
      let brief: MusicBrief | null = null;
      let tokens = { input: 0, output: 0 };
      let fallback = false;
      try {
        const story = input.moments.map((moment) => ({
          title: moment.title,
          narration: moment.narration,
          media: moment.mediaIds.length,
        }));
        const result = await generateJson({
          system: COMPOSER_SYSTEM,
          parts: [
            {
              text: [
                `Workspace tone: ${ctx.workspace.tone}.`,
                `Workspace: ${ctx.workspace.name}. ${ctx.workspace.description ?? ""}`.trim(),
                `Video title: ${input.title}.`,
                input.userRequest ? `User request for the music (highest priority): ${input.userRequest}` : "No special request from the user.",
              ].join("\n"),
            },
            { text: `Story moments (Spanish):\n${JSON.stringify(story)}` },
          ],
          schema: briefSchema,
          temperature: 0.7,
        });
        brief = { ...result.data, userRequest: input.userRequest };
        tokens = result.usage;
      } catch (err) {
        fallback = true;
        console.error("composer fallback", err);
      }
      const value = brief ?? fallbackBrief(ctx.workspace.tone, input.userRequest);
      return {
        value,
        output: { genre: value.genre, bpm: value.bpm, fallback },
        tokens,
        doneMessage: fallback ? `Musica por defecto (${value.genre})` : `Direccion musical: ${value.genre}, ${value.bpm} BPM`,
      };
    },
  );
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function buildMusicPrompt(
  brief: MusicBrief,
  moments: PlanMoment[],
  design: PlanDesign,
  title: string,
  flags: { hasClosing: boolean },
): { prompt: string; totalSeconds: number } {
  const layout = layoutTimeline(moments, design, { hasTitle: Boolean(title), hasClosing: flags.hasClosing });
  const total = Math.ceil(layout.total);
  const body = layout.bodyEnd - layout.introSeconds;
  const last = layout.durations[layout.durations.length - 1] ?? 0;

  const introEnd = layout.introSeconds;
  const buildEnd = introEnd + body * 0.45;
  const peakEnd = Math.min(layout.bodyEnd - body * 0.1, Math.max(buildEnd + body * 0.25, layout.bodyEnd - last));
  const section = (name: MusicBrief["arc"][number]["section"]) => brief.arc.find((step) => step.section === name)?.description ?? "";

  const lines = [
    `[${clock(0)} - ${clock(introEnd)}] Intro: ${section("intro")}`,
    `[${clock(introEnd)} - ${clock(buildEnd)}] Build: ${section("build")}`,
    `[${clock(buildEnd)} - ${clock(peakEnd)}] Peak: ${section("peak")} A short riser leads into the start of this section.`,
    `[${clock(peakEnd)} - ${clock(total)}] Outro: ${section("outro")}`,
  ];

  const prompt = [
    `Create a ${total}-second ${brief.vocals ? "song" : "instrumental soundtrack"} for a personal memory video titled "${title}".`,
    `Style: ${brief.genre}. Mood: ${brief.mood}.`,
    `Tempo: exactly ${brief.bpm} BPM, steady 4/4, no tempo changes. Key: ${brief.key}.`,
    `Instrumentation: ${brief.instruments.join(", ")}.`,
    brief.userRequest ? `The listener asked for: ${brief.userRequest}` : "",
    "Structure with timestamps:",
    ...lines,
    "Production: warm, modern and clean mix with plenty of headroom, no clipping, no harsh high end. The first downbeat lands exactly at 0:00 with no silence before it. Keep the melody in a mid register and the arrangement uncluttered.",
    `The track must resolve naturally and end cleanly at ${clock(total)}, with the final chord ringing out and fading, never cut off abruptly.`,
    brief.vocals ? "Vocals in Spanish are welcome, with original lyrics about shared memories." : "Instrumental only, no vocals, no choir, no spoken words.",
    brief.avoid.length ? `Avoid: ${brief.avoid.join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return { prompt, totalSeconds: total };
}

export async function readDuration(bytes: Buffer, mimeType: string): Promise<number | undefined> {
  try {
    const meta = await parseBuffer(bytes, { mimeType }, { duration: true });
    return meta.format.duration ? Math.round(meta.format.duration * 10) / 10 : undefined;
  } catch {
    return undefined;
  }
}

export async function ensureMusic(
  ctx: JobContext,
  plan: StoryPlanDoc,
  flags: { hasClosing: boolean },
): Promise<PlanMusic | null> {
  const existing = plan.design.music;
  if (!existing) return null;
  if (existing.r2Key && (await headObject(existing.r2Key))) return existing;

  return runAgent(
    ctx,
    {
      agent: "editor",
      model: { provider: "google", name: env.MUSIC_MODEL },
      promptVersion: LYRIA_PROMPT_VERSION,
      startMessage: "Generando la banda sonora",
    },
    async () => {
      const { prompt, totalSeconds } = buildMusicPrompt(existing.brief, plan.moments, plan.design, plan.title, flags);
      const models = [env.MUSIC_MODEL, env.MUSIC_FALLBACK_MODEL].filter((model, index, all) => all.indexOf(model) === index);
      let generated: Awaited<ReturnType<typeof generateMusic>> | null = null;
      let used = "";
      let lastError: unknown = null;
      for (const model of models) {
        try {
          generated = await generateMusic(model, model === env.MUSIC_MODEL ? prompt : `${prompt}\nMake it a 30-second piece.`);
          used = model;
          break;
        } catch (err) {
          lastError = err;
          console.warn(`music generation unavailable with ${model}: ${err instanceof Error ? err.message.slice(0, 240) : "unknown error"}`);
          if (err instanceof GeminiError && !err.retryable) break;
        }
      }
      if (!generated && env.STABILITY_API_KEY) {
        try {
          generated = await generateStabilityMusic(prompt, totalSeconds);
          used = "stability:stable-audio-2.5";
        } catch (err) {
          lastError = err;
          console.warn(`music generation unavailable with Stable Audio: ${err instanceof Error ? err.message.slice(0, 240) : "unknown error"}`);
        }
      }
      if (!generated) {
        const quotaExceeded = lastError instanceof GeminiError && lastError.code === "quota_exceeded";
        const detail = lastError instanceof Error ? lastError.message.slice(0, 240) : "provider unavailable";
        return {
          value: null,
          skipped: true,
          output: { reason: quotaExceeded ? "quota_exceeded" : "provider_unavailable" },
          doneMessage: !env.STABILITY_API_KEY && quotaExceeded
            ? "Se agotó la cuota de Lyria. Configura STABILITY_API_KEY para usar Stable Audio como respaldo, o agrega una pista con MUSIC_R2_KEY/MUSIC_URL."
            : `No se pudo generar la banda sonora: ${detail}. Revisa STABILITY_API_KEY o agrega una pista con MUSIC_R2_KEY/MUSIC_URL.`,
        };
      }

      const durationSeconds = await readDuration(generated.bytes, generated.mimeType);
      const r2Key = `workspaces/${ctx.workspace.id}/music/${randomUUID()}${generated.extension}`;
      await putObject(r2Key, generated.bytes, generated.mimeType);
      const music: PlanMusic = { brief: existing.brief, r2Key, model: used, ...(durationSeconds ? { durationSeconds } : {}) };
      await storyPlans.setMusic(ctx.workspace.id, plan.version, music);
      return {
        value: music,
        output: { model: used, durationSeconds: durationSeconds ?? null, requestedSeconds: totalSeconds, bytes: generated.bytes.length },
        doneMessage: `Banda sonora lista (${used}${durationSeconds ? `, ${Math.round(durationSeconds)} s` : ""})`,
      };
    },
  );
}
