import { runCurator } from "../../agents/curator/curator.js";
import type { JobContext } from "../context.js";
import { emitEvent, enqueueJob } from "../queue.js";

export async function handleAnalysis(ctx: JobContext): Promise<void> {
  const result = await runCurator(ctx);
  await enqueueJob({
    workspaceId: ctx.workspace.id,
    requestedBy: ctx.job.requested_by,
    stage: "storyboard",
    idempotencyKey: `after-analysis:${ctx.job.id}`,
  });
  await emitEvent(ctx.job.id, ctx.workspace.id, null, "succeeded", `Analisis completo: ${result.usable} recuerdos listos`);
}
