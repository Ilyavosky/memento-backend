import { backupWorkspaceToDrive } from "../../integrations/drive/client.js";
import type { JobContext } from "../context.js";
import { emitEvent, setProgress } from "../queue.js";

export async function handleDriveBackup(ctx: JobContext): Promise<void> {
  await emitEvent(ctx.job.id, ctx.workspace.id, null, "started", "Respaldando recuerdos y entregables en Google Drive");
  const assetId = typeof ctx.job.payload.assetId === "string" ? ctx.job.payload.assetId : undefined;
  const result = await backupWorkspaceToDrive(ctx.workspace.id, assetId);
  await setProgress(ctx.job.id, 100);
  await emitEvent(
    ctx.job.id,
    ctx.workspace.id,
    null,
    "succeeded",
    result.backedUp ? `Se verificaron ${result.backedUp} archivos en Google Drive` : "Los archivos ya estaban respaldados en Google Drive",
  );
}
