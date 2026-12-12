import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { sendWorkspaceInvitationEmail } from "../../integrations/email/resend.js";
import { requireAuth } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/workspace-access.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";
import { uuidParam } from "../../lib/params.js";

export const workspaceInvitationsRouter = Router({ mergeParams: true });
export const invitationsRouter = Router();

const createInvitationSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    role: z.enum(["editor", "contributor", "viewer"]).default("contributor"),
    ttlHours: z.number().int().min(1).max(720).default(168),
  })
  .strict();

const acceptInvitationSchema = z.object({ token: z.string().trim().min(8).max(200) }).strict();

workspaceInvitationsRouter.use(requireAuth, requireRole("owner"));

workspaceInvitationsRouter.post(
  "/",
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const body = createInvitationSchema.parse(req.body ?? {});
    const { data, error } = await auth.db.rpc("create_invitation", {
      p_workspace: access.id,
      p_email: body.email ?? null,
      p_role: body.role,
      p_ttl_hours: body.ttlHours,
    });
    raise(error, { status: 500, code: "invitation_create_failed", message: "No se pudo crear la invitacion" });
    const token = data as string;
    const inviteUrl = `${env.APP_URL.replace(/\/+$/, "")}/join?token=${token}`;
    let emailSent = false;

    if (body.email) {
      const [workspaceRes, profileRes] = await Promise.all([
        auth.db.from("workspaces").select("name").eq("id", access.id).maybeSingle(),
        auth.db.from("profiles").select("display_name").eq("user_id", auth.userId).maybeSingle(),
      ]);
      const workspaceName = (workspaceRes.data?.name as string | undefined) ?? "tu espacio compartido";
      const inviterName =
        (profileRes.data?.display_name as string | undefined)?.trim() ||
        auth.email?.split("@")[0] ||
        "Alguien de tu grupo";

      const result = await sendWorkspaceInvitationEmail(body.email, {
        workspaceName,
        inviterName,
        role: body.role,
        inviteUrl,
        expiresInHours: body.ttlHours,
      });
      emailSent = result.sent;
    }

    res.status(201).json({
      token,
      inviteUrl,
      role: body.role,
      email: body.email ?? null,
      expiresInHours: body.ttlHours,
      emailSent,
    });
  }),
);

workspaceInvitationsRouter.get(
  "/",
  handle(async (req, res) => {
    const auth = req.auth!;
    const access = req.workspace!;
    const { data, error } = await auth.db
      .from("invitations")
      .select("id, workspace_id, email, role, status, expires_at, invited_by, created_at, accepted_by, accepted_at")
      .eq("workspace_id", access.id)
      .order("created_at", { ascending: false });
    raise(error, { status: 500, code: "invitation_list_failed", message: "No se pudieron leer las invitaciones" });
    res.json({ invitations: data ?? [] });
  }),
);

invitationsRouter.use(requireAuth);

invitationsRouter.post(
  "/accept",
  handle(async (req, res) => {
    const auth = req.auth!;
    const body = acceptInvitationSchema.parse(req.body);
    const { data, error } = await auth.db.rpc("accept_invitation", { p_token: body.token });
    raise(error, { status: 500, code: "invitation_accept_failed", message: "No se pudo aceptar la invitacion" });
    res.json({ workspaceId: data });
  }),
);

invitationsRouter.delete(
  "/:invitationId",
  handle(async (req, res) => {
    const auth = req.auth!;
    const invitationId = uuidParam(req, "invitationId");
    const { error } = await auth.db.rpc("revoke_invitation", { p_invitation: invitationId });
    raise(error, { status: 500, code: "invitation_revoke_failed", message: "No se pudo revocar la invitacion" });
    res.status(204).end();
  }),
);
