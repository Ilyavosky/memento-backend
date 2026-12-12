import { createHash } from "node:crypto";
import { z } from "zod";
import { env } from "../../config/env.js";
import { ANALYSIS_RETENTION_DAYS, INLINE_ANALYSIS_LIMIT_BYTES } from "../../lib/constants.js";
import { mapPool } from "../../lib/pool.js";
import { mediaAnalysis } from "../../db/repositories.js";
import type { MediaAnalysisDoc } from "../../db/mongo-types.js";
import { generateJson, type GeminiPart } from "../../integrations/gemini/client.js";
import { getObjectBytes } from "../../integrations/storage/r2.js";
import { supabaseAdmin } from "../../db/supabase.js";
import type { JobContext } from "../../orchestrator/context.js";
import { emitEvent, setProgress } from "../../orchestrator/queue.js";
import { runAgent } from "../../orchestrator/run-agent.js";
import type { AssetRow } from "../../types/db.js";

export const CURATOR_PROMPT_VERSION = "curator-v2";

const analysisSchema = z.object({
  description: z.string().min(1).max(1500),
  transcript: z.string().max(15000).nullable().optional(),
  capturedAt: z
    .object({ iso: z.string().nullable(), confidence: z.number().min(0).max(1) })
    .nullable()
    .optional(),
  quality: z
    .object({
      sharpness: z.number().min(0).max(1),
      exposure: z.number().min(0).max(1),
      issues: z.array(z.string().max(100)).max(10),
    })
    .optional(),
  focus: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).nullable().optional(),
  tags: z.array(z.string().max(50)).max(15),
  uncertainFields: z.array(z.string().max(100)).max(10),
});

type Analysis = z.infer<typeof analysisSchema>;

const SYSTEM_PROMPT = `You are the Curator agent of a collaborative memory app. You analyze one media item contributed by a participant.
Rules:
- Write every text field in Spanish.
- Describe only what is visible or audible. Never invent names, places, dates or events.
- Never identify real people by name or from their face. Describe people generically (for example "dos personas sonriendo").
- If something cannot be determined, list it in uncertainFields instead of guessing.
- For audio, transcribe the speech faithfully in "transcript" and summarize it in "description".
- "capturedAt.iso" must be an ISO 8601 date only when the media itself shows evidence of it; otherwise use null with confidence 0.
- "focus" is the center of the main subject as fractions of the frame: x from 0 (left edge) to 1 (right edge) and y from 0 (top edge) to 1 (bottom edge). When people are visible, point at the center of the face or of the group's faces, not at the body. For a video use the main subject of the most representative moment. Use null for audio or when there is no clear subject.
- quality.sharpness and quality.exposure are scores from 0 to 1. Use quality.issues for problems such as "borrosa" or "sobreexpuesta". Omit quality for audio.
Return only JSON with this shape:
{"description": string, "transcript": string|null, "capturedAt": {"iso": string|null, "confidence": number}, "quality": {"sharpness": number, "exposure": number, "issues": string[]}, "focus": {"x": number, "y": number}|null, "tags": string[], "uncertainFields": string[]}`;

const GEMINI_AUDIO_MIME: Record<string, string> = {
  "audio/mpeg": "audio/mp3",
  "audio/mp4": "audio/aac",
};

export function geminiMimeType(mime: string): string {
  return GEMINI_AUDIO_MIME[mime] ?? mime;
}

export function resolveCapturedAt(
  asset: Pick<AssetRow, "captured_at">,
  analysis: Pick<Analysis, "capturedAt"> | null,
): MediaAnalysisDoc["capturedAt"] {
  if (asset.captured_at) {
    const value = new Date(asset.captured_at);
    if (!Number.isNaN(value.getTime())) return { value, source: "user", confidence: 1 };
  }
  const iso = analysis?.capturedAt?.iso;
  const confidence = analysis?.capturedAt?.confidence ?? 0;
  if (iso && confidence >= 0.5) {
    const value = new Date(iso);
    if (!Number.isNaN(value.getTime())) return { value, source: "inferred", confidence };
  }
  return { value: null, source: "unknown" };
}

interface AssetOutcome {
  status: "analyzed" | "duplicate" | "skipped" | "failed";
  tokens: { input: number; output: number };
}

async function setAssetStatus(assetId: string, status: AssetRow["status"], failureReason: string | null = null) {
  await supabaseAdmin.from("assets").update({ status, failure_reason: failureReason }).eq("id", assetId);
}

async function analyzeAsset(ctx: JobContext, asset: AssetRow): Promise<AssetOutcome> {
  const tokens = { input: 0, output: 0 };
  const now = new Date();
  const base = {
    workspaceId: ctx.workspace.id,
    mediaId: asset.id,
    jobId: ctx.job.id,
    version: await mediaAnalysis.nextVersion(asset.id),
    kind: asset.kind,
    model: { provider: "google", name: env.GEMINI_MODEL },
    promptVersion: CURATOR_PROMPT_VERSION,
    createdAt: now,
    expiresAt: new Date(now.getTime() + ANALYSIS_RETENTION_DAYS * 86_400_000),
  };

  if (asset.kind === "note") {
    const text = asset.context_note ?? "";
    await mediaAnalysis.insert({
      ...base,
      description: text.slice(0, 2000) || "Nota sin texto",
      capturedAt: resolveCapturedAt(asset, null),
      duplicateOfMediaId: null,
      tags: ["nota"],
      uncertainFields: [],
    });
    await setAssetStatus(asset.id, "ready");
    return { status: "analyzed", tokens };
  }

  if (!asset.r2_key) throw new Error("El archivo no tiene objeto en almacenamiento");

  const tooLarge = asset.size_bytes > INLINE_ANALYSIS_LIMIT_BYTES;
  if (tooLarge) {
    await mediaAnalysis.insert({
      ...base,
      description: (asset.context_note ?? "Archivo grande sin analizar").slice(0, 2000),
      capturedAt: resolveCapturedAt(asset, null),
      duplicateOfMediaId: null,
      tags: [],
      uncertainFields: ["contenido"],
    });
    await setAssetStatus(asset.id, "ready");
    return { status: "skipped", tokens };
  }

  const bytes = await getObjectBytes(asset.r2_key);
  const contentHash = createHash("sha256").update(bytes).digest("hex");
  const duplicate = await mediaAnalysis.findByHash(ctx.workspace.id, contentHash);
  if (duplicate && duplicate.mediaId !== asset.id) {
    await mediaAnalysis.insert({
      ...base,
      description: `Duplicado de otro archivo: ${duplicate.description}`.slice(0, 2000),
      capturedAt: resolveCapturedAt(asset, null),
      duplicateOfMediaId: duplicate.mediaId,
      contentHash,
      tags: duplicate.tags,
      uncertainFields: [],
    });
    await setAssetStatus(asset.id, "ready");
    return { status: "duplicate", tokens };
  }

  const parts: GeminiPart[] = [
    {
      text: [
        `Media kind: ${asset.kind}.`,
        asset.original_name ? `Original file name: ${asset.original_name}.` : "",
        asset.context_note ? `Note from the contributor: ${asset.context_note}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    },
    { inlineData: { mimeType: geminiMimeType(asset.mime_type), data: bytes.toString("base64") } },
  ];

  const result = await generateJson({ system: SYSTEM_PROMPT, parts, schema: analysisSchema, temperature: 0.2 });
  tokens.input += result.usage.input;
  tokens.output += result.usage.output;

  const analysis = result.data;
  const clampList = (items: string[], max: number) => items.slice(0, max).map((item) => item.slice(0, 200));
  const doc: MediaAnalysisDoc = {
    ...base,
    description: analysis.description.slice(0, 2000),
    capturedAt: resolveCapturedAt(asset, analysis),
    duplicateOfMediaId: null,
    contentHash,
    tags: clampList(analysis.tags, 30),
    uncertainFields: clampList(analysis.uncertainFields, 20),
  };
  if (analysis.transcript) doc.transcript = analysis.transcript.slice(0, 20000);
  if (analysis.focus) doc.focus = analysis.focus;
  if (analysis.quality) doc.quality = { ...analysis.quality, issues: clampList(analysis.quality.issues, 20) };
  await mediaAnalysis.insert(doc);
  await setAssetStatus(asset.id, "ready");
  return { status: "analyzed", tokens };
}

export async function runCurator(ctx: JobContext): Promise<{ analyzed: number; usable: number }> {
  const { data, error } = await supabaseAdmin
    .from("assets")
    .select("*")
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .in("status", ["uploaded", "analyzing", "ready", "failed"])
    .order("created_at", { ascending: true });
  if (error) throw new Error(`No se pudieron leer los archivos: ${error.message}`);
  const assets = (data ?? []) as AssetRow[];
  if (assets.length === 0) throw new Error("No hay archivos para analizar");

  return runAgent(
    ctx,
    {
      agent: "curator",
      model: { provider: "google", name: env.GEMINI_MODEL },
      promptVersion: CURATOR_PROMPT_VERSION,
      startMessage: `Revisando ${assets.length} recuerdos`,
    },
    async () => {
      const pending: AssetRow[] = [];
      for (const asset of assets) {
        if (!(await mediaAnalysis.hasAnalysis(asset.id))) pending.push(asset);
      }

      const counts = { analyzed: 0, duplicate: 0, skipped: 0, failed: 0 };
      const tokens = { input: 0, output: 0 };
      let done = 0;

      await mapPool(pending, 2, async (asset) => {
        await setAssetStatus(asset.id, "analyzing");
        try {
          const outcome = await analyzeAsset(ctx, asset);
          counts[outcome.status] += 1;
          tokens.input += outcome.tokens.input;
          tokens.output += outcome.tokens.output;
        } catch (err) {
          counts.failed += 1;
          const reason = err instanceof Error ? err.message : String(err);
          await setAssetStatus(asset.id, "failed", reason.slice(0, 500));
          await emitEvent(ctx.job.id, ctx.workspace.id, "curator", "failed", `No se pudo analizar un archivo: ${reason}`);
        }
        done += 1;
        await setProgress(ctx.job.id, (done / pending.length) * 100);
      });

      const usable = assets.length - counts.failed;
      if (usable === 0) throw new Error("Ningun archivo pudo analizarse");

      return {
        value: { analyzed: counts.analyzed, usable },
        inputRefs: assets.map((asset) => asset.id),
        output: { assets: assets.length, alreadyAnalyzed: assets.length - pending.length, ...counts },
        tokens,
        doneMessage: `Analice ${counts.analyzed} recuerdos nuevos (${counts.duplicate} duplicados, ${counts.failed} con error)`,
      };
    },
  );
}
