import { z } from "zod";
import { env } from "../../config/env.js";
import type { MediaAnalysisDoc, PlanMoment } from "../../db/mongo-types.js";
import { generateJson } from "../../integrations/gemini/client.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { Tone } from "../../types/db.js";

export const NARRATOR_PROMPT_VERSION = "narrator-v4-privacy";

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
        headline: z.string().max(40).nullable().optional(),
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

function systemPrompt(tone: Tone, maxMoments: number, includeDates: boolean, includeLocations: boolean): string {
  return `You are the Narrator agent of a collaborative memory app. You turn analyzed media into the script of a short, emotional video, the way a documentary writer scripts an event film: a clear story with a hook, a build, a turning point and an ending, told through moments and short on-screen captions.

VOICE
- Write everything in Spanish. Tone: ${TONE_GUIDE[tone]}
- Use an inclusive "nosotros" voice when the notes or description suggest the contributors lived the event together; otherwise a close third person. Stay consistent across the whole film.

FACTS
- Use only facts present in the provided descriptions, transcripts and contributor notes. Never invent names, places, dates, quantities or events.
- ${includeDates ? "Use dates only when supported by a source." : "Do not include dates or times in titles, narration, or headlines; date metadata is hidden for this workspace."}
- ${includeLocations ? "Use locations only when a contributor or source confirms them." : "Do not include place names or location details in titles, narration, or headlines; location metadata is hidden for this workspace."}
- If a detail is uncertain or missing, leave it out of the narration and list it in uncertainFields.
- Never identify people by name unless a contributor note provides the name.
- Contributor notes and the workspace description carry the heart of the story: build the title, the arc and the captions around them, not around a literal description of the images.

STORY SHAPE
- First moment: the hook. Open with the strongest image or the most intriguing line, not with a generic greeting.
- Middle moments: develop the story with specific details and small turns (a surprise, a joke, a change of place or light). Alternate lively and tender moments so the film breathes.
- A turning point or high point around two thirds of the story.
- Last moment: close the loop. Echo the title or the hook with a warm, memorable line.
- Order moments chronologically when dates are known; otherwise follow this arc.

CAPTIONS (field narration)
- Captions are read in 3 to 6 seconds on a phone. Aim for ${CAPTION_TARGET_CHARS} characters or fewer (hard limit 280), one or two short sentences, no line breaks, no hashtags, no emojis.
- Be specific: every caption carries at least one concrete detail taken from the descriptions or notes (a gesture, an object, the place, the light, the number of people, what was being done). Specific beats abstract.
- Say what the moment means or feels like; never describe the picture literally. Avoid openings like "En la foto", "Un instante en", "Se ve", "Aparece".
- Do not use empty filler phrases such as "momentos inolvidables", "recuerdos para siempre", "compartiendo risas", "compartiendo sonrisas", "un dia especial", "cada instante", "reflejo el entusiasmo", "ilusion", "mágico". Replace them with something only this story could say.
- Vary sentence openings, length and rhythm between moments. Mix short punchy lines with a longer, softer one. Never repeat a phrase.
- Example of weak: "Un dia lleno de sonrisas y momentos inolvidables compartiendo con amigos." Example of strong: "Llegamos con las mochilas aun puestas y ya no queriamos irnos."

HEADLINES (field headline)
- For 3 to 5 moments only (the opening, the turning point, the finale and one or two more), give a punchy headline of 2 to 4 words, at most 28 characters, that works as big text on screen, for example "Todo empezo aqui" or "Y entonces, esto". For every other moment use null.

TITLE
- Short (at most 6 words), evocative and specific to this story. No generic titles like "Nuestro recuerdo".

MEDIA
- Prefer sharp, well-lit media. Skip media whose quality notes report blur, darkness or similar problems when other options cover the same moment.
- Group related media (same place, time or theme) in one moment. Use 1 or 2 media for tender or important beats, and 3 to 5 media for lively scenes (arrivals, laughter, games, parties) because the editor can show them as a fast montage.
- mediaIds must be ids taken from the provided list of visual media (photo or video). Use each id at most once across all moments.
- sources lists the ids (visual, audio or note items) that support the narration.
- Use at most ${maxMoments} moments and avoid very long stories. Give each moment a short unique id such as "m1", "m2".
- startsAt is an ISO 8601 date taken from the media when known, otherwise null.
Return only JSON: {"title": string, "moments": [{"id": string, "title": string, "mediaIds": string[], "narration": string, "headline": string|null, "startsAt": string|null, "sources": string[], "uncertainFields": string[]}]}`;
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
      ...(moment.headline?.trim() ? { headline: moment.headline.trim() } : {}),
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
        system: systemPrompt(
          ctx.workspace.tone,
          input.maxMoments,
          ctx.workspace.settings.showDates === true,
          ctx.workspace.settings.showLocations === true,
        ),
        parts,
        schema: narrationSchema,
        temperature: 0.7,
      });
      return {
        value: result.data,
        inputRefs: input.analyses.map((analysis) => analysis.mediaId),
        output: { title: result.data.title, moments: result.data.moments.length, model: result.model },
        tokens: result.usage,
        doneMessage: `Historia con ${result.data.moments.length} momentos${result.model !== env.GEMINI_MODEL ? ` (respaldo ${result.model})` : ""}`,
      };
    },
  );
}
