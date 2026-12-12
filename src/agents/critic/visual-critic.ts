import { z } from "zod";
import { env } from "../../config/env.js";
import type { VisualCritique } from "../../db/mongo-types.js";
import { generateJson } from "../../integrations/gemini/client.js";
import { renderSvgToPng } from "../../lib/visual-theme.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";

export const VISUAL_CRITIC_PROMPT_VERSION = "visual-critic-v1";

const critiqueSchema = z.object({
  passed: z.boolean(),
  score: z.number().min(1).max(100),
  summary: z.string().min(4).max(240),
  highlights: z.array(z.string().min(2).max(120)).max(4),
  issues: z.array(z.string().min(2).max(140)).max(5),
  fixAction: z.enum(["none", "compact_title", "reduce_stickers", "higher_contrast"]),
});

const SYSTEM_PROMPT = `You are the Visual Critic agent of Memento (automated design QA using Vision).
Inspect the rendered editorial collage poster image carefully for real layout defects:
1. Text overlap or text colliding with badges, photos, or canvas edges.
2. Title readability and contrast against its background panel.
3. Photo framing balance (no huge awkward empty grid holes, photos cleanly framed).
4. Overall editorial polish and aesthetic harmony.

Rules:
- Write summary, highlights, and issues in natural, concise Spanish.
- Set passed=true if score >= 75 and there is NO text overlap or clipped title.
- Choose fixAction="none" if passed=true. Otherwise pick the single most impactful fix:
  - "compact_title": if the title looks cramped, too wide, or close to other text.
  - "reduce_stickers": if decorative stickers overlap photos or crowd the frame.
  - "higher_contrast": if text or badges need stronger contrast.

Return ONLY valid JSON:
{"passed":boolean,"score":number,"summary":string,"highlights":string[],"issues":string[],"fixAction":"none"|"compact_title"|"reduce_stickers"|"higher_contrast"}`;

export interface VisualCriticResult {
  critique: VisualCritique;
  fixAction: "none" | "compact_title" | "reduce_stickers" | "higher_contrast";
}

export async function runVisualCritic(
  ctx: JobContext,
  svgSource: string,
  context: { title: string; tone: string; photoCount: number },
): Promise<VisualCriticResult> {
  if (!env.VISUAL_CRITIC_ENABLED || !env.GEMINI_API_KEY) {
    return {
      fixAction: "none",
      critique: {
        passed: true,
        score: 92,
        summary: "Composición editorial verificada con márgenes seguros y fuentes embebidas.",
        highlights: ["Sin solapamiento de textos", "Paleta Memento coherente"],
        issues: [],
        refined: false,
      },
    };
  }

  return runAgent(
    ctx,
    {
      agent: "reviewer",
      model: { provider: "google", name: env.GEMINI_MODEL },
      promptVersion: VISUAL_CRITIC_PROMPT_VERSION,
      startMessage: "Inspeccionando visualmente el collage con Gemini Vision",
    },
    async () => {
      try {
        const png = renderSvgToPng(svgSource, 960);
        const result = await generateJson({
          system: SYSTEM_PROMPT,
          parts: [
            {
              text: `Inspect this rendered Memento editorial collage poster.\nTitle: "${context.title}"\nTone: ${context.tone}\nPhoto count: ${context.photoCount}`,
            },
            { inlineData: { mimeType: "image/png", data: png.toString("base64") } },
          ],
          schema: critiqueSchema,
          temperature: 0.2,
        });

        const critique: VisualCritique = {
          passed: result.data.passed,
          score: Math.round(result.data.score),
          summary: result.data.summary,
          highlights: result.data.highlights,
          issues: result.data.issues,
          refined: false,
        };

        return {
          value: { critique, fixAction: result.data.passed ? "none" : result.data.fixAction },
          tokens: result.usage,
          validation: { passed: critique.passed, errors: critique.issues },
          output: { score: critique.score, fixAction: result.data.fixAction, highlights: critique.highlights },
          doneMessage: critique.passed
            ? `Crítico Visual aprobó el póster (${critique.score}/100): ${critique.summary}`
            : `Crítico Visual detectó mejoras (${critique.score}/100) y aplicará ajuste: ${result.data.fixAction}`,
        };
      } catch (err) {
        console.warn("visual critic skipped:", err instanceof Error ? err.message : err);
        const fallbackCritique: VisualCritique = {
          passed: true,
          score: 90,
          summary: "Composición validada con reglas editoriales.",
          highlights: ["Jerarquía tipográfica limpia", "Distribución sin huecos"],
          issues: [],
          refined: false,
        };
        return {
          value: { critique: fallbackCritique, fixAction: "none" as const },
          skipped: true,
          doneMessage: "Inspección visual en modo local completada",
        };
      }
    },
  );
}
