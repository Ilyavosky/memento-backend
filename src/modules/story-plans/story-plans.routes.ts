import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { HttpError } from "../../lib/http-error.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { storyPlans } from "../../db/repositories.js";
import { assertQuota, enqueueJob, hasActiveJobs, renderQuotaAvailable, setWorkspaceStatus } from "../../orchestrator/queue.js";

export const storyPlansRouter = Router({ mergeParams: true });

storyPlansRouter.use(requireAuth);

const updatePlanSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    moments: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            title: z.string().trim().min(1).max(200).optional(),
            narration: z.string().trim().max(1000).optional(),
          })
          .strict(),
      )
      .max(60)
      .optional(),
  })
  .strict();

storyPlansRouter.get(
  "/",
  requireRole(),
  handle(async (req, res) => {
    const access = req.workspace!;
    const plan = await storyPlans.latest(access.id);
    if (!plan) throw new HttpError(404, "plan_not_found", "Todavia no hay una historia");
    res.json({ plan });
  }),
);

storyPlansRouter.patch(
  "/",
  requireRole("owner", "editor"),
  handle(async (req, res) => {
    const access = req.workspace!;
    const body = updatePlanSchema.parse(req.body);
    const plan = await storyPlans.latest(access.id);
    if (!plan || plan.status !== "draft") {
      throw new HttpError(409, "plan_not_editable", "Solo se puede editar una historia en borrador");
    }

    let moments = plan.moments;
    if (body.moments) {
      const edits = new Map(body.moments.map((moment) => [moment.id, moment]));
      for (const id of edits.keys()) {
        if (!plan.moments.some((moment) => moment.id === id)) {
          throw new HttpError(400, "unknown_moment", `Momento desconocido: ${id}`);
        }
      }
      moments = plan.moments.map((moment) => {
        const edit = edits.get(moment.id);
        if (!edit) return moment;
        return {
          ...moment,
          title: edit.title ?? moment.title,
          narration: edit.narration ?? moment.narration,
        };
      });
    }

    const ok = await storyPlans.updateDraft(access.id, plan.version, { title: body.title, moments });
    if (!ok) throw new HttpError(409, "plan_not_editable", "Solo se puede editar una historia en borrador");
    res.json({ plan: await storyPlans.latest(access.id) });
  }),
);

storyPlansRouter.post(
  "/approve",
  requireRole("owner", "editor"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const plan = await storyPlans.latest(access.id);
    if (!plan || plan.status !== "draft") {
      throw new HttpError(409, "plan_not_approvable", "No hay una historia en borrador para aprobar");
    }
    if (await hasActiveJobs(access.id)) {
      throw new HttpError(409, "pipeline_busy", "Ya hay un proceso en curso para este espacio");
    }

    const workspace = await supabaseAdmin.from("workspaces").select("max_renders").eq("id", access.id).single();
    raise(workspace.error, { status: 500, code: "workspace_query_failed", message: "No se pudo leer el espacio" });
    assertQuota(await renderQuotaAvailable(access.id, workspace.data?.max_renders as number));

    const approved = await storyPlans.approve(access.id, plan.version, auth.userId);
    if (!approved) throw new HttpError(409, "plan_not_approvable", "La historia ya no esta en borrador");

    const job = await enqueueJob({
      workspaceId: access.id,
      requestedBy: auth.userId,
      stage: "render",
      payload: { planVersion: plan.version },
      idempotencyKey: `approve:${plan.version}`,
    });
    await setWorkspaceStatus(access.id, "processing");
    res.status(202).json({ planVersion: plan.version, job });
  }),
);
