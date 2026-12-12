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
import { countAvailableVisualAssets } from "../../lib/visual-assets.js";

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
            excluded: z.boolean().optional(),
          })
          .strict(),
      )
      .max(60)
      .optional(),
  })
  .strict();

storyPlansRouter.get(
  "/",
  requireRole("owner", "editor"),
  handle(async (req, res) => {
    const access = req.workspace!;
    const plan = await storyPlans.latest(access.id);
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
      if (edits.size !== body.moments.length || edits.size !== plan.moments.length) {
        throw new HttpError(400, "invalid_moment_order", "Incluye cada capítulo una sola vez al guardar el orden");
      }
      for (const id of edits.keys()) {
        if (!plan.moments.some((moment) => moment.id === id)) {
          throw new HttpError(400, "unknown_moment", `Momento desconocido: ${id}`);
        }
      }
      moments = body.moments.map((edit) => {
        const moment = plan.moments.find((candidate) => candidate.id === edit.id)!;
        return {
          ...moment,
          title: edit.title ?? moment.title,
          narration: edit.narration ?? moment.narration,
          excluded: edit.excluded ?? moment.excluded ?? false,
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
  requireRole("owner"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const plan = await storyPlans.latest(access.id);
    if (!plan || plan.status !== "draft") {
      throw new HttpError(409, "plan_not_approvable", "No hay una historia en borrador para aprobar");
    }
    if (plan.moments.every((moment) => moment.excluded)) {
      throw new HttpError(409, "empty_curation", "Incluye al menos un capítulo antes de aprobar la historia");
    }
    const mediaIds = plan.moments.filter((moment) => !moment.excluded).flatMap((moment) => moment.mediaIds);
    if ((await countAvailableVisualAssets(access.id, mediaIds)) < 2) {
      throw new HttpError(409, "minimum_visual_assets", "La historia necesita al menos 2 fotos o videos disponibles para generar los entregables");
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
