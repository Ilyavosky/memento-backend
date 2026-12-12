import { env } from "../../config/env.js";

export interface ShotstackEdit {
  timeline: { background?: string; tracks: Array<{ clips: Array<Record<string, unknown>> }> };
  output: Record<string, unknown>;
}

export type ShotstackStatus =
  | "queued"
  | "fetching"
  | "preprocessing"
  | "generating"
  | "rendering"
  | "saving"
  | "done"
  | "failed";

export interface ShotstackRender {
  id: string;
  status: ShotstackStatus;
  url: string | null;
  error: string | null;
}

interface RenderResponse {
  success?: boolean;
  message?: string;
  response?: { id?: string; status?: ShotstackStatus; url?: string; error?: string; message?: string };
}

function baseUrl(): string {
  return `https://api.shotstack.io/edit/${env.SHOTSTACK_ENV}`;
}

function apiKey(): string {
  if (!env.SHOTSTACK_API_KEY) throw new Error("SHOTSTACK_API_KEY no esta configurada");
  return env.SHOTSTACK_API_KEY;
}

export async function submitRender(edit: ShotstackEdit): Promise<string> {
  const response = await fetch(`${baseUrl()}/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "x-api-key": apiKey() },
    body: JSON.stringify(edit),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await response.json().catch(() => ({}))) as RenderResponse;
  if (!response.ok || !json.response?.id) {
    throw new Error(`Shotstack rechazo el render (${response.status}): ${JSON.stringify(json).slice(0, 300)}`);
  }
  return json.response.id;
}

export async function getRender(id: string): Promise<ShotstackRender> {
  const response = await fetch(`${baseUrl()}/render/${encodeURIComponent(id)}`, {
    headers: { Accept: "application/json", "x-api-key": apiKey() },
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await response.json().catch(() => ({}))) as RenderResponse;
  if (!response.ok || !json.response?.status) {
    throw new Error(`Shotstack no devolvio el estado (${response.status}): ${JSON.stringify(json).slice(0, 300)}`);
  }
  return {
    id,
    status: json.response.status,
    url: json.response.url ?? null,
    error: json.response.error ?? json.response.message ?? null,
  };
}
