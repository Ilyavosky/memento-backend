import type { MediaAnalysisDoc, PlanDesign, PlanMoment } from "../../db/mongo-types.js";
import type { JobContext } from "../../orchestrator/context.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import { MIN_SECONDS_PER_MEDIA } from "../designer/designer.js";

export const REVIEWER_PROMPT_VERSION = "reviewer-rules-v2";

const CAPTION_WARN_CHARS = 160;

export interface ReviewResult {
  passed: boolean;
  errors: string[];
  warnings: string[];
}

export interface ReviewInput {
  moments: PlanMoment[];
  design: PlanDesign;
  analyses: MediaAnalysisDoc[];
  maxDurationSeconds: number;
}

export function reviewPlan(input: ReviewInput): ReviewResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const known = new Map(input.analyses.map((analysis) => [analysis.mediaId, analysis]));
  const visual = new Set(
    input.analyses
      .filter((analysis) => (analysis.kind === "photo" || analysis.kind === "video") && !analysis.duplicateOfMediaId)
      .map((analysis) => analysis.mediaId),
  );

  if (input.moments.length === 0) errors.push("La historia no tiene momentos");

  const ids = new Set<string>();
  const used = new Set<string>();
  for (const moment of input.moments) {
    if (ids.has(moment.id)) errors.push(`Id de momento repetido: ${moment.id}`);
    ids.add(moment.id);

    if (moment.mediaIds.length === 0) errors.push(`El momento ${moment.id} no tiene medios`);
    if (moment.narration.trim().length === 0) errors.push(`El momento ${moment.id} no tiene narracion`);
    if (moment.narration.length > 280) errors.push(`La narracion de ${moment.id} supera 280 caracteres`);
    else if (moment.narration.length > CAPTION_WARN_CHARS) {
      warnings.push(`La narracion de ${moment.id} es larga para un subtitulo (${moment.narration.length} caracteres)`);
    }

    for (const mediaId of moment.mediaIds) {
      if (!known.has(mediaId)) errors.push(`El momento ${moment.id} usa un medio inexistente: ${mediaId}`);
      else if (!visual.has(mediaId)) errors.push(`El momento ${moment.id} usa un medio que no es foto o video valido: ${mediaId}`);
      if (used.has(mediaId)) errors.push(`El medio ${mediaId} aparece en mas de un momento`);
      used.add(mediaId);
    }

    for (const source of moment.sources) {
      if (!known.has(source)) errors.push(`El momento ${moment.id} cita una fuente inexistente: ${source}`);
    }

    const uncertain = moment.mediaIds.flatMap((mediaId) => known.get(mediaId)?.uncertainFields ?? []);
    if (uncertain.length > 0 && moment.uncertainFields.length === 0) {
      warnings.push(`El momento ${moment.id} usa medios con datos inciertos sin marcarlos`);
    }
  }

  const designIds = new Set(input.design.moments.map((moment) => moment.id));
  for (const moment of input.moments) {
    if (!designIds.has(moment.id)) errors.push(`Falta el diseno del momento ${moment.id}`);
  }

  const totalMedia = input.moments.reduce((sum, moment) => sum + moment.mediaIds.length, 0);
  if (totalMedia * MIN_SECONDS_PER_MEDIA > input.maxDurationSeconds) {
    errors.push(
      `Hay demasiados medios (${totalMedia}) para ${input.maxDurationSeconds} s: elige menos o descarta los de menor calidad`,
    );
  }

  const total = input.design.moments.reduce((sum, moment) => sum + moment.durationSeconds, 0);
  if (total > input.maxDurationSeconds + 0.5) errors.push(`La duracion total (${Math.round(total)} s) supera el maximo`);

  const unused = [...visual].filter((mediaId) => !used.has(mediaId));
  if (unused.length > 0) warnings.push(`${unused.length} medios validos no se usaron en la historia`);

  return { passed: errors.length === 0, errors, warnings };
}

export async function runReviewer(ctx: JobContext, input: ReviewInput): Promise<ReviewResult> {
  return runAgent(
    ctx,
    {
      agent: "reviewer",
      model: { provider: "internal", name: "rules" },
      promptVersion: REVIEWER_PROMPT_VERSION,
      startMessage: "Revisando que la historia sea fiel a los recuerdos",
    },
    async () => {
      const result = reviewPlan(input);
      return {
        value: result,
        inputRefs: input.moments.map((moment) => moment.id),
        output: { warnings: result.warnings.slice(0, 20) },
        validation: { passed: result.passed, errors: result.errors },
        doneMessage: result.passed
          ? `Historia aprobada por el revisor (${result.warnings.length} avisos)`
          : `El revisor encontro ${result.errors.length} problemas`,
      };
    },
  );
}
