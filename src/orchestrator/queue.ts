import { supabaseAdmin } from "../db/supabase.js";
import { raise } from "../lib/db-errors.js";
import { HttpError } from "../lib/http-error.js";
import type { AgentName, EventStatus, JobRow, JobStage, WorkspaceStatus } from "../types/db.js";

export interface EnqueueInput {
  workspaceId: string;
  requestedBy: string;
  stage: JobStage;
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
}

export async function enqueueJob(input: EnqueueInput): Promise<JobRow | null> {
  const { data, error } = await supabaseAdmin
    .from("jobs")
    .insert({
      workspace_id: input.workspaceId,
      requested_by: input.requestedBy,
      stage: input.stage,
      payload: input.payload ?? {},
      idempotency_key: input.idempotencyKey ?? null,
    })
    .select("*")
    .single();
  if (error?.code === "23505") return null;
  raise(error, { status: 500, code: "job_create_failed", message: "No se pudo crear la tarea" });
  return data as JobRow;
}

export async function hasActiveJobs(workspaceId: string): Promise<boolean> {
  const { count, error } = await supabaseAdmin
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .in("status", ["queued", "running"]);
  raise(error, { status: 500, code: "job_query_failed", message: "No se pudo leer el estado de las tareas" });
  return (count ?? 0) > 0;
}

export async function hasActiveContentJobs(workspaceId: string): Promise<boolean> {
  const { count, error } = await supabaseAdmin
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .neq("stage", "drive_backup")
    .in("status", ["queued", "running"]);
  raise(error, { status: 500, code: "job_query_failed", message: "No se pudo leer el estado de las tareas" });
  return (count ?? 0) > 0;
}

export async function renderQuotaAvailable(workspaceId: string, maxRenders: number): Promise<boolean> {
  const { count, error } = await supabaseAdmin
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("workspace_id", workspaceId)
    .eq("stage", "render")
    .neq("status", "cancelled")
    .neq("status", "failed");
  raise(error, { status: 500, code: "job_query_failed", message: "No se pudo leer el estado de las tareas" });
  return (count ?? 0) < maxRenders;
}

export async function setWorkspaceStatus(workspaceId: string, status: WorkspaceStatus): Promise<void> {
  const { error } = await supabaseAdmin.from("workspaces").update({ status }).eq("id", workspaceId);
  raise(error, { status: 500, code: "workspace_update_failed", message: "No se pudo actualizar el espacio" });
}

export async function emitEvent(
  jobId: string,
  workspaceId: string,
  agent: AgentName | null,
  status: EventStatus,
  message: string,
): Promise<void> {
  const { error } = await supabaseAdmin.from("job_events").insert({
    job_id: jobId,
    workspace_id: workspaceId,
    agent,
    status,
    message: message.slice(0, 500),
  });
  if (error) console.error("job event failed", error.message);
}

export async function setProgress(jobId: string, progress: number): Promise<void> {
  if (!Number.isFinite(progress)) {
    console.error("job progress skipped: non-finite value", { jobId, progress });
    return;
  }
  const value = Math.max(0, Math.min(100, Math.round(progress)));
  const { error } = await supabaseAdmin.from("jobs").update({ progress: value }).eq("id", jobId);
  if (error) console.error("job progress failed", error.message);
}

export function assertQuota(available: boolean): void {
  if (!available) {
    throw new HttpError(409, "render_limit_reached", "El espacio alcanzo el maximo de renders");
  }
}
