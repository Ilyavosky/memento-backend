import { AGENT_RUN_RETENTION_DAYS } from "../lib/constants.js";
import { agentRuns } from "../db/repositories.js";
import type { AgentName } from "../types/db.js";
import type { JobContext } from "./context.js";
import { emitEvent } from "./queue.js";

export interface AgentSpec {
  agent: AgentName;
  model: { provider: string; name: string };
  promptVersion: string;
  startMessage: string;
}

export interface AgentResult<T> {
  value: T;
  inputRefs?: string[];
  output?: Record<string, unknown>;
  validation?: { passed: boolean; errors?: string[] };
  tokens?: { input: number; output: number };
  doneMessage: string;
  skipped?: boolean;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

export async function runAgent<T>(ctx: JobContext, spec: AgentSpec, fn: () => Promise<AgentResult<T>>): Promise<T> {
  const startedAt = new Date();
  const expiresAt = new Date(startedAt.getTime() + AGENT_RUN_RETENTION_DAYS * 86_400_000);
  await emitEvent(ctx.job.id, ctx.workspace.id, spec.agent, "started", spec.startMessage);
  let runId: Awaited<ReturnType<typeof agentRuns.start>> | null = null;

  try {
    runId = await agentRuns.start({
      workspaceId: ctx.workspace.id,
      jobId: ctx.job.id,
      agent: spec.agent,
      status: "started",
      model: spec.model,
      promptVersion: spec.promptVersion,
      error: null,
      startedAt,
      finishedAt: null,
      expiresAt,
    });
    const result = await fn();
    const finishedAt = new Date();
    await agentRuns.finish(runId, {
      status: result.skipped ? "skipped" : "succeeded",
      inputRefs: result.inputRefs?.slice(0, 100).map((ref) => clip(ref, 200)),
      output: result.output,
      validation: result.validation
        ? {
            passed: result.validation.passed,
            errors: result.validation.errors?.slice(0, 50).map((error) => clip(error, 200)),
          }
        : undefined,
      tokens: result.tokens,
      finishedAt,
      durationMs: Math.round(finishedAt.getTime() - startedAt.getTime()),
    });
    await emitEvent(ctx.job.id, ctx.workspace.id, spec.agent, result.skipped ? "skipped" : "succeeded", result.doneMessage);
    return result.value;
  } catch (err) {
    const finishedAt = new Date();
    const message = err instanceof Error ? err.message : String(err);
    if (runId) await agentRuns
      .finish(runId, {
        status: "failed",
        error: clip(message, 4000),
        finishedAt,
        durationMs: Math.round(finishedAt.getTime() - startedAt.getTime()),
      })
      .catch((finishError) => console.error("agent run finish failed", finishError));
    await emitEvent(ctx.job.id, ctx.workspace.id, spec.agent, "failed", message);
    throw err;
  }
}
