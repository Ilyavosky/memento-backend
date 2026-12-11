import { z } from "zod";
import { env } from "../../config/env.js";
import type { MediaAnalysisDoc, PlanMoment } from "../../db/mongo-types.js";
import { generateJson } from "../../integrations/gemini/client.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { Tone } from "../../types/db.js";

export const NARRATOR_PROMPT_VERSION = "narrator-v2";

const uuid = z.string().uuid();

const narrationSchema = z.object({
  title: z.string().min(1).max(200),
  moments: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        title: z.string().min(1).max(200),
        mediaIds: z.array(uuid).min(1).max(60),
        narration: z.string().max(280),
        startsAt: z.string().nullable().optional(),
        sources: z.array(uuid).max(20),
        uncertainFields: z.array(z.string().max(100)).max(20),
      }),
    )
    .min(1)
    .max(30),
});

export type NarratorOutput = z.infer<typeof narrationSchema>;

const TONE_GUIDE: Record<Tone, string> = {
  warm: "Calido y cercano, como quien cuenta un recuerdo querido.",
  funny: "Ligero y divertido, con humor amable y sin burlarse de nadie.",
  nostalgic: "Nostalgico y sereno, con mirada hacia atras.",
  epic: "Epico y energico, como una aventura que vale la pena contar.",
  minimal: "Sobrio y directo, frases cortas y sin adornos.",
};

export const CAPTION_TARGET_CHARS = 110;

function systemPrompt(tone: Tone, maxMoments: number): string {
  return `You are the Narrator agent of a collaborative memory app. You turn analyzed media into a short, emotional video story made of moments, and write the on-screen caption of each moment.
Rules:
- Write everything in Spanish. Tone: ${TONE_GUIDE[tone]}
- Use only facts present in the provided descriptions, transcripts and contributor notes. Never invent names, places, dates, quantities or events.
- If a detail is uncertain or missing, leave it out of the narration and list it in uncertainFields.
- Never identify people by name unless a contributor note provides the name.
- Contributor notes and the workspace description carry the heart of the story: build the title and the captions around them, not around a literal description of the image.
- Captions are read in 3 to 6 seconds on a phone. Aim for ${CAPTION_TARGET_CHARS} characters or fewer per narration (hard limit 280), one or two short sentences, no line breaks, no hashtags, no emojis.
- Never describe the picture literally (avoid openings like "En la foto", "Un instante en", "Se ve", "Aparece"). Say what the moment means or feels like.
- Vary sentence openings and rhythm between moments. Never repeat the same phrase twice.
- The first moment opens the story and the last one closes it with a warm, memorable line.
- The title is short (at most 6 words), evocative and specific to this story.
- Prefer sharp, well-lit media. Skip media whose quality notes report blur, darkness or similar problems when other options cover the same moment.
- Group related media (same place, time or theme) in one moment, 1 to 4 media per moment, and avoid very long stories.
- mediaIds must be ids taken from the provided list of visual media (photo or video). Use each id at most once across all moments.
- sources lists the ids (visual, audio or note items) that support the narration.
- Order moments chronologically when dates are known; otherwise follow a natural story arc.
- Use at most ${maxMoments} moments. Give each moment a short unique id such as "m1", "m2".
- startsAt is an ISO 8601 date taken from the media when known, otherwise null.
Return only JSON: {"title": string, "moments": [{"id": string, "title": string, "mediaIds": string[], "narration": string, "startsAt": string|null, "sources": string[], "uncertainFields": string[]}]}`;
}

export function toNarratorInput(analyses: MediaAnalysisDoc[], notesByMedia: Map<string, string>) {
  return analyses.map((analysis) => ({
    id: analysis.mediaId,
    kind: analysis.kind,
    capturedAt: analysis.capturedAt.value ? analysis.capturedAt.value.toISOString() : null,
    description: analysis.description,
    transcript: analysis.transcript ?? null,
    tags: analysis.tags,
    uncertainFields: analysis.uncertainFields,
    contributorNote: notesByMedia.get(analysis.mediaId) ?? null,
    quality: analysis.quality ?? null,
  }));
}

export function toPlanMoments(output: NarratorOutput): PlanMoment[] {
  return output.moments.map((moment) => {
    const parsed = moment.startsAt ? new Date(moment.startsAt) : null;
    return {
      id: moment.id,
      title: moment.title,
      startsAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed : null,
      mediaIds: moment.mediaIds,
      narration: moment.narration,
      sources: moment.sources,
      uncertainFields: moment.uncertainFields,
    };
  });
}

export async function runNarrator(
  ctx: JobContext,
  input: { analyses: MediaAnalysisDoc[]; notesByMedia: Map<string, string>; maxMoments: number; feedback: string[] },
): Promise<NarratorOutput> {
  return runAgent(
    ctx,
    {
      agent: "narrator",
      model: { provider: "google", name: env.GEMINI_MODEL },
      promptVersion: NARRATOR_PROMPT_VERSION,
      startMessage: input.feedback.length ? "Reescribiendo la historia con las correcciones" : "Armando la historia",
    },
    async () => {
      const items = toNarratorInput(input.analyses, input.notesByMedia);
      const parts = [
        { text: `Workspace: ${ctx.workspace.name}. ${ctx.workspace.description ?? ""}`.trim() },
        { text: `Media items:\n${JSON.stringify(items)}` },
        ...(input.feedback.length ? [{ text: `Corrige estos problemas de la version anterior:\n- ${input.feedback.join("\n- ")}` }] : []),
      ];
      const result = await generateJson({
        system: systemPrompt(ctx.workspace.tone, input.maxMoments),
        parts,
        schema: narrationSchema,
        temperature: 0.7,
      });
      return {
        value: result.data,
        inputRefs: input.analyses.map((analysis) => analysis.mediaId),
        output: { title: result.data.title, moments: result.data.moments.length },
        tokens: result.usage,
        doneMessage: `Historia con ${result.data.moments.length} momentos`,
      };
    },
  );
}
