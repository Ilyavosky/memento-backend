import { Router } from "express";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { HttpError } from "../../lib/http-error.js";
import { uuidParam } from "../../lib/params.js";
import { READ_URL_TTL_SECONDS } from "../../lib/constants.js";
import { signedDownloadUrl } from "../../integrations/storage/r2.js";
import type { DeliverableRow } from "../../types/db.js";

export const deliverablesRouter = Router({ mergeParams: true });

deliverablesRouter.use(requireAuth);

async function withUrl(row: DeliverableRow) {
  return {
    ...row,
    url: row.status === "ready" && row.r2_key ? await signedDownloadUrl(row.r2_key, READ_URL_TTL_SECONDS) : null,
  };
}

deliverablesRouter.get(
  "/",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const { data, error } = await auth.db
      .from("deliverables")
      .select("*")
      .eq("workspace_id", access.id)
      .order("created_at", { ascending: false });
    raise(error, { status: 500, code: "deliverable_list_failed", message: "No se pudieron leer los entregables" });
    res.json({ deliverables: await Promise.all(((data ?? []) as DeliverableRow[]).map(withUrl)) });
  }),
);

deliverablesRouter.get(
  "/:deliverableId",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const deliverableId = uuidParam(req, "deliverableId");
    const { data, error } = await auth.db
      .from("deliverables")
      .select("*")
      .eq("id", deliverableId)
      .eq("workspace_id", access.id)
      .maybeSingle();
    raise(error, { status: 500, code: "deliverable_query_failed", message: "No se pudo leer el entregable" });
    if (!data) throw new HttpError(404, "deliverable_not_found", "Entregable no encontrado");
    res.json({ deliverable: await withUrl(data as DeliverableRow) });
  }),
);
