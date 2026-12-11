import { z } from "zod";
import { env } from "../../config/env.js";
import type { PlanDesign, PlanMoment } from "../../db/mongo-types.js";
import { generateJson } from "../../integrations/gemini/client.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { Orientation } from "../../types/db.js";

export const DESIGNER_PROMPT_VERSION = "designer-v1";

export const MIN_SECONDS_PER_MEDIA = 2;
export const MAX_SECONDS_PER_MEDIA = 8;

const designSchema = z.object({
  coverMediaId: z.string().uuid().nullable(),
  moments: z.array(
    z.object({
      id: z.string(),
      durationSeconds: z.number().min(1).max(120),
      transition: z.enum(["fade", "slide", "zoom", "none"]),
    }),
  ),
});

type DesignerOutput = z.infer<typeof designSchema>;

const SYSTEM_PROMPT = `You are the Designer agent of a collaborative memory app. You decide the pacing and visual transitions of a short video made from story moments.
Rules:
- For each moment give durationSeconds and one transition: "fade", "slide", "zoom" or "none".
- Durations must allow between ${MIN_SECONDS_PER_MEDIA} and ${MAX_SECONDS_PER_MEDIA} seconds per media item in the moment. Slower moments suit emotional content; faster ones suit lively content.
- Keep the total duration within the maximum provided.
- coverMediaId is the id of the best photo or video to use as cover, or null.
Return only JSON: {"coverMediaId": string|null, "moments": [{"id": string, "durationSeconds": number, "transition": "fade"|"slide"|"zoom"|"none"}]}`;

export function normalizeDesign(
  raw: DesignerOutput | null,
  moments: PlanMoment[],
  orientation: Orientation,
  maxDurationSeconds: number,
): PlanDesign {
  const byId = new Map((raw?.moments ?? []).map((moment) => [moment.id, moment]));
  const entries = moments.map((moment) => {
    const count = moment.mediaIds.length;
    const min = count * MIN_SECONDS_PER_MEDIA;
    const max = count * MAX_SECONDS_PER_MEDIA;
    const suggested = byId.get(moment.id);
    const base = suggested?.durationSeconds ?? count * 4;
    return {
      id: moment.id,
      min,
      duration: Math.min(max, Math.max(min, base)),
      transition: suggested?.transition ?? ("fade" as const),
    };
  });

  const total = entries.reduce((sum, entry) => sum + entry.duration, 0);
  if (total > maxDurationSeconds) {
    const floor = entries.reduce((sum, entry) => sum + entry.min, 0);
    const spare = Math.max(0, maxDurationSeconds - floor);
    const extra = total - floor;
    for (const entry of entries) {
      const share = extra > 0 ? (entry.duration - entry.min) / extra : 0;
      entry.duration = entry.min + spare * share;
    }
  }

  const allMedia = new Set(moments.flatMap((moment) => moment.mediaIds));
  const cover = raw?.coverMediaId && allMedia.has(raw.coverMediaId) ? raw.coverMediaId : (moments[0]?.mediaIds[0] ?? null);

  return {
    orientation,
    coverMediaId: cover,
    moments: entries.map((entry) => ({
      id: entry.id,
      durationSeconds: Math.round(entry.duration * 10) / 10,
      transition: entry.transition,
    })),
  };
}

export async function runDesigner(
  ctx: JobContext,
  input: { moments: PlanMoment[]; orientation: Orientation; maxDurationSeconds: number },
): Promise<PlanDesign> {
  return runAgent(
    ctx,
    {
      agent: "designer",
      model: { provider: "google", name: env.GEMINI_MODEL },
      promptVersion: DESIGNER_PROMPT_VERSION,
      startMessage: "Definiendo ritmo y transiciones",
    },
    async () => {
      const summary = input.moments.map((moment) => ({
        id: moment.id,
        title: moment.title,
        mediaCount: moment.mediaIds.length,
        mediaIds: moment.mediaIds,
        narrationLength: moment.narration.length,
      }));
      let raw: DesignerOutput | null = null;
      let tokens = { input: 0, output: 0 };
      let fallback = false;
      try {
        const result = await generateJson({
          system: SYSTEM_PROMPT,
          parts: [
            { text: `Tone: ${ctx.workspace.tone}. Maximum total duration: ${input.maxDurationSeconds} seconds.` },
            { text: `Moments:\n${JSON.stringify(summary)}` },
          ],
          schema: designSchema,
          temperature: 0.5,
        });
        raw = result.data;
        tokens = result.usage;
      } catch (err) {
        fallback = true;
        console.error("designer fallback", err);
      }

      const design = normalizeDesign(raw, input.moments, input.orientation, input.maxDurationSeconds);
      const total = design.moments.reduce((sum, moment) => sum + moment.durationSeconds, 0);
      return {
        value: design,
        inputRefs: input.moments.map((moment) => moment.id),
        output: { totalSeconds: total, fallback },
        tokens,
        doneMessage: fallback ? `Ritmo por defecto, ${Math.round(total)} s en total` : `Video de ${Math.round(total)} s`,
      };
    },
  );
}
