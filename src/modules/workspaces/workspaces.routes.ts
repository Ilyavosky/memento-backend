import { Router } from "express";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { HttpError } from "../../lib/http-error.js";
import { uuidParam } from "../../lib/params.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { deleteObjects } from "../../integrations/storage/r2.js";
import { createWorkspaceSchema, updateMemberSchema, updateWorkspaceSchema } from "./workspaces.schemas.js";

export const workspacesRouter = Router();

workspacesRouter.use(requireAuth);

workspacesRouter.post(
  "/",
  handle(async (req, res) => {
    const auth = req.auth!;
    const body = createWorkspaceSchema.parse(req.body);
    const { data, error } = await auth.db
      .from("workspaces")
      .insert({
        owner_id: auth.userId,
        name: body.name,
        description: body.description,
        tone: body.tone,
        settings: { mode: "open", showDates: false, showLocations: false, showAuthors: false, ...body.settings },
        status: "collecting",
      })
      .select("*")
      .single();
    raise(error, { status: 500, code: "workspace_create_failed", message: "No se pudo crear el espacio" });
    res.status(201).json({ workspace: { ...data, role: "owner" } });
  }),
);

workspacesRouter.get(
  "/",
  handle(async (req, res) => {
    const auth = req.auth!;
    const [workspaces, memberships] = await Promise.all([
      auth.db.from("workspaces").select("*").order("created_at", { ascending: false }),
      auth.db.from("memberships").select("workspace_id, role").eq("user_id", auth.userId),
    ]);
    raise(workspaces.error, { status: 500, code: "workspace_list_failed", message: "No se pudieron leer los espacios" });
    raise(memberships.error, { status: 500, code: "workspace_list_failed", message: "No se pudieron leer los espacios" });
    const roles = new Map<string, string>((memberships.data ?? []).map((row) => [row.workspace_id as string, row.role as string]));
    res.json({
      workspaces: (workspaces.data ?? []).map((workspace) => ({ ...workspace, role: roles.get(workspace.id as string) ?? null })),
    });
  }),
);

workspacesRouter.get(
  "/:workspaceId",
  requireRole(),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const { data, error } = await auth.db.from("workspaces").select("*").eq("id", access.id).single();
    raise(error, { status: 500, code: "workspace_query_failed", message: "No se pudo leer el espacio" });
    res.json({ workspace: { ...data, role: access.role } });
  }),
);

workspacesRouter.patch(
  "/:workspaceId",
  requireRole("owner"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const body = updateWorkspaceSchema.parse(req.body);
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.tone !== undefined) patch.tone = body.tone;
    if (body.settings !== undefined) {
      const existing = await auth.db.from("workspaces").select("settings").eq("id", access.id).single();
      raise(existing.error, { status: 500, code: "workspace_query_failed", message: "No se pudo leer la configuración" });
      if (!existing.data) throw new HttpError(404, "workspace_not_found", "Espacio no encontrado");
      patch.settings = { ...(existing.data.settings ?? {}), ...body.settings };
    }
    if (body.status !== undefined) patch.status = body.status;
    if (Object.keys(patch).length === 0) throw new HttpError(400, "empty_update", "No hay cambios que aplicar");

    const { data, error } = await auth.db.from("workspaces").update(patch).eq("id", access.id).select("*").single();
    raise(error, { status: 500, code: "workspace_update_failed", message: "No se pudo actualizar el espacio" });
    res.json({ workspace: { ...data, role: access.role } });
  }),
);

workspacesRouter.delete(
  "/:workspaceId",
  requireRole("owner"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;

    const [assets, deliverables] = await Promise.all([
      supabaseAdmin.from("assets").select("r2_key").eq("workspace_id", access.id).not("r2_key", "is", null),
      supabaseAdmin.from("deliverables").select("r2_key").eq("workspace_id", access.id).not("r2_key", "is", null),
    ]);
    const keys = [...(assets.data ?? []), ...(deliverables.data ?? [])].map((row) => row.r2_key as string);

    const { error } = await auth.db.from("workspaces").delete().eq("id", access.id);
    raise(error, { status: 500, code: "workspace_delete_failed", message: "No se pudo eliminar el espacio" });

    await deleteObjects(keys).catch((err) => console.error("r2 cleanup failed", err));
    res.status(204).end();
  }),
);

workspacesRouter.get(
  "/:workspaceId/members",
  requireRole("owner"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const memberships = await auth.db
      .from("memberships")
      .select("user_id, role, joined_at")
      .eq("workspace_id", access.id)
      .order("joined_at", { ascending: true });
    raise(memberships.error, { status: 500, code: "members_query_failed", message: "No se pudieron leer los miembros" });

    const ids = (memberships.data ?? []).map((row) => row.user_id as string);
    const profiles = ids.length
      ? await auth.db.from("profiles").select("user_id, display_name, avatar_url").in("user_id", ids)
      : { data: [], error: null };
    raise(profiles.error, { status: 500, code: "members_query_failed", message: "No se pudieron leer los miembros" });

    const byUser = new Map((profiles.data ?? []).map((row) => [row.user_id as string, row]));
    res.json({
      members: (memberships.data ?? []).map((row) => ({
        userId: row.user_id,
        role: row.role,
        joinedAt: row.joined_at,
        displayName: byUser.get(row.user_id as string)?.display_name ?? null,
        avatarUrl: byUser.get(row.user_id as string)?.avatar_url ?? null,
      })),
    });
  }),
);

workspacesRouter.patch(
  "/:workspaceId/members/:userId",
  requireRole("owner"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const userId = uuidParam(req, "userId");
    const body = updateMemberSchema.parse(req.body);
    const { data, error } = await auth.db
      .from("memberships")
      .update({ role: body.role })
      .eq("workspace_id", access.id)
      .eq("user_id", userId)
      .select("user_id, role")
      .maybeSingle();
    raise(error, { status: 500, code: "member_update_failed", message: "No se pudo cambiar el rol" });
    if (!data) throw new HttpError(404, "member_not_found", "Miembro no encontrado");
    res.json({ member: { userId: data.user_id, role: data.role } });
  }),
);

workspacesRouter.delete(
  "/:workspaceId/members/:userId",
  requireRole("owner"),
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const userId = uuidParam(req, "userId");
    const { data, error } = await auth.db
      .from("memberships")
      .delete()
      .eq("workspace_id", access.id)
      .eq("user_id", userId)
      .select("user_id");
    raise(error, { status: 500, code: "member_delete_failed", message: "No se pudo quitar al miembro" });
    if (!data || data.length === 0) {
      throw new HttpError(409, "cannot_remove", "No se puede quitar a este miembro");
    }
    res.status(204).end();
  }),
);
