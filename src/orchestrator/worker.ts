import { supabaseAdmin } from "../db/supabase.js";
import { sleep } from "../lib/pool.js";
import type { JobRow, WorkspaceRow } from "../types/db.js";
import type { JobContext } from "./context.js";
import { handleAnalysis } from "./handlers/analysis.js";
import { handleDelivery } from "./handlers/delivery.js";
import { handleDriveBackup } from "./handlers/drive-backup.js";
import { handleRender } from "./handlers/render.js";
import { handleStoryboard } from "./handlers/storyboard.js";
import { emitEvent, setWorkspaceStatus } from "./queue.js";

const LOCK_SECONDS = 300;
const HEARTBEAT_MS = 60_000;
const IDLE_MS = 2000;
const ERROR_BACKOFF_MS = 5000;

const HANDLERS: Record<JobRow["stage"], (ctx: JobContext) => Promise<void>> = {
  analysis: handleAnalysis,
  storyboard: handleStoryboard,
  render: handleRender,
  delivery: handleDelivery,
  drive_backup: handleDriveBackup,
};

async function claimNext(workerId: string): Promise<JobRow | null> {
  const { data, error } = await supabaseAdmin.rpc("claim_next_job", {
    p_worker: workerId,
    p_lock_seconds: LOCK_SECONDS,
  });
  if (error) throw new Error(`claim_next_job fallo: ${error.message}`);
  const rows = (data ?? []) as JobRow[];
  return rows[0] ?? null;
}

async function complete(jobId: string, ok: boolean, message: string | null): Promise<void> {
  const { error } = await supabaseAdmin.rpc("complete_job", { p_job: jobId, p_ok: ok, p_error: message });
  if (error) console.error("complete_job fallo", error.message);
}

export async function processJob(job: JobRow, workerId: string): Promise<void> {
  const workspace = await supabaseAdmin.from("workspaces").select("*").eq("id", job.workspace_id).maybeSingle();
  if (!workspace.data) {
    await complete(job.id, false, "El espacio ya no existe");
    return;
  }

  const ctx: JobContext = { job, workspace: workspace.data as WorkspaceRow };
  const heartbeat = setInterval(() => {
    void (async () => {
      const { error } = await supabaseAdmin
        .from("jobs")
        .update({ locked_at: new Date().toISOString() })
        .eq("id", job.id)
        .eq("locked_by", workerId);
      if (error) console.error("heartbeat fallo", error.message);
    })();
  }, HEARTBEAT_MS);

  try {
    await HANDLERS[job.stage](ctx);
    await complete(job.id, true, null);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`job ${job.id} (${job.stage}) fallo`, message);
    const info = (err as { errInfo?: unknown }).errInfo;
    if (info) console.error("detalle de validacion", JSON.stringify(info, null, 1).slice(0, 4000));
    await complete(job.id, false, message.slice(0, 1000));

    const latest = await supabaseAdmin.from("jobs").select("status").eq("id", job.id).maybeSingle();
    if (latest.data?.status === "failed") {
      await emitEvent(job.id, job.workspace_id, null, "failed", `El proceso fallo: ${message}`);
      if (job.stage !== "drive_backup") {
        await setWorkspaceStatus(job.workspace_id, "collecting").catch(() => undefined);
      }
    } else {
      await emitEvent(job.id, job.workspace_id, null, "skipped", "Reintentando mas tarde");
    }
  } finally {
    clearInterval(heartbeat);
  }
}

export function startWorker(workerId: string): { stop: () => Promise<void> } {
  let stopping = false;
  const loop = (async () => {
    while (!stopping) {
      try {
        const job = await claimNext(workerId);
        if (!job) {
          await sleep(IDLE_MS);
          continue;
        }
        await processJob(job, workerId);
      } catch (err) {
        console.error("worker error", err);
        await sleep(ERROR_BACKOFF_MS);
      }
    }
  })();

  return {
    stop: async () => {
      stopping = true;
      await loop;
    },
  };
}
