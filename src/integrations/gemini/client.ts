import type { z } from "zod";
import { env } from "../../config/env.js";
import { sleep } from "../../lib/pool.js";

export type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };

export interface GenerateJsonOptions<T> {
  system: string;
  parts: GeminiPart[];
  schema: z.ZodType<T>;
  temperature?: number;
}

export interface GenerateJsonResult<T> {
  data: T;
  usage: { input: number; output: number };
  model: string;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  promptFeedback?: { blockReason?: string };
}

const MAX_ATTEMPTS = 4;

export class GeminiError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly code?: "quota_exceeded",
  ) {
    super(message);
    this.name = "GeminiError";
  }
}

async function callOnce(
  options: GenerateJsonOptions<unknown>,
  parts: GeminiPart[],
  model: string,
): Promise<{ text: string; usage: { input: number; output: number } }> {
  if (!env.GEMINI_API_KEY) throw new GeminiError("GEMINI_API_KEY no esta configurada", false);

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: options.system }] },
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: options.temperature ?? 0.4,
        },
      }),
      signal: AbortSignal.timeout(120_000),
    },
  );

  if (!response.ok) {
    const body = (await response.text()).replace(/\s+/g, " ").slice(0, 900);
    const quotaExceeded = response.status === 429;
    const retryable = !quotaExceeded && response.status >= 500;
    throw new GeminiError(`Gemini (${model}) respondio ${response.status}: ${body}`, retryable, quotaExceeded ? "quota_exceeded" : undefined);
  }

  const json = (await response.json()) as GeminiResponse;
  if (json.promptFeedback?.blockReason) {
    throw new GeminiError(`Gemini bloqueo la solicitud: ${json.promptFeedback.blockReason}`, false);
  }
  const text = json.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
  if (!text.trim()) throw new GeminiError("Gemini devolvio una respuesta vacia", true);

  return {
    text,
    usage: {
      input: json.usageMetadata?.promptTokenCount ?? 0,
      output: json.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(trimmed);
}

async function generateJsonWithModel<T>(options: GenerateJsonOptions<T>, model: string): Promise<GenerateJsonResult<T>> {
  let parts = options.parts;
  const usage = { input: 0, output: 0 };
  let lastError: Error = new GeminiError("Gemini no respondio", true);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const result = await callOnce(options as GenerateJsonOptions<unknown>, parts, model);
      usage.input += result.usage.input;
      usage.output += result.usage.output;

      const parsed = options.schema.safeParse(extractJson(result.text));
      if (parsed.success) return { data: parsed.data, usage, model };

      const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
      lastError = new GeminiError(`Respuesta con formato invalido: ${issues.slice(0, 300)}`, true);
      parts = [
        ...options.parts,
        { text: `Tu respuesta anterior no cumplio el formato. Corrige estos problemas y responde solo con JSON valido: ${issues.slice(0, 600)}` },
      ];
    } catch (err) {
      lastError = err as Error;
      if (err instanceof GeminiError && !err.retryable) throw err;
      if (err instanceof SyntaxError) {
        parts = [...options.parts, { text: "Tu respuesta anterior no era JSON valido. Responde solo con JSON valido." }];
      }
    }
    if (attempt < MAX_ATTEMPTS) await sleep(1000 * 2 ** (attempt - 1));
  }
  throw lastError;
}

export async function generateJson<T>(options: GenerateJsonOptions<T>): Promise<GenerateJsonResult<T>> {
  try {
    return await generateJsonWithModel(options, env.GEMINI_MODEL);
  } catch (primaryError) {
    const fallbackModel = env.GEMINI_FALLBACK_MODEL;
    if (
      !(primaryError instanceof GeminiError) ||
      primaryError.code !== "quota_exceeded" ||
      !fallbackModel ||
      fallbackModel === env.GEMINI_MODEL
    ) {
      throw primaryError;
    }

    try {
      return await generateJsonWithModel(options, fallbackModel);
    } catch (fallbackError) {
      const message = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      throw new GeminiError(
        `${primaryError.message}. El modelo de respaldo ${fallbackModel} tambien fallo: ${message}`,
        fallbackError instanceof GeminiError && fallbackError.retryable,
        fallbackError instanceof GeminiError ? fallbackError.code : undefined,
      );
    }
  }
}
