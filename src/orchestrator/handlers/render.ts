import { runEditor } from "../../agents/editor/editor.js";
import { storyPlans } from "../../db/repositories.js";
import type { JobContext } from "../context.js";
import { enqueueJob } from "../queue.js";

export async function handleRender(ctx: JobContext): Promise<void> {
  const plan = await storyPlans.latestApproved(ctx.workspace.id);
  if (!plan) throw new Error("No hay una historia aprobada para renderizar");

  const result = await runEditor(ctx, plan);
  await enqueueJob({
    workspaceId: ctx.workspace.id,
    requestedBy: ctx.job.requested_by,
    stage: "delivery",
    payload: { manifestVersion: result.manifestVersion, planVersion: plan.version },
    idempotencyKey: `after-render:${ctx.job.id}`,
  });
}
