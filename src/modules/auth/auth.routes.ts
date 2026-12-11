import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth.js";
import { HttpError } from "../../lib/http-error.js";
import { handle } from "../../lib/async-handler.js";
import { raise } from "../../lib/db-errors.js";

export const authRouter = Router();

const profileUpdateSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    avatarUrl: z.string().url().max(2000).nullable().optional(),
    preferences: z.record(z.unknown()).optional(),
  })
  .strict();

authRouter.get(
  "/me",
  requireAuth,
  handle(async (req, res) => {
    const auth = req.auth!;
    const { data, error } = await auth.db
      .from("profiles")
      .select("user_id, display_name, avatar_url, preferences, created_at")
      .eq("user_id", auth.userId)
      .maybeSingle();
    raise(error, { status: 500, code: "profile_query_failed", message: "No se pudo leer el perfil" });
    if (!data) throw new HttpError(404, "profile_not_found", "Perfil no encontrado");
    res.json({ profile: data, email: auth.email });
  }),
);

authRouter.patch(
  "/me",
  requireAuth,
  handle(async (req, res) => {
    const auth = req.auth!;
    const body = profileUpdateSchema.parse(req.body);
    const patch: Record<string, unknown> = {};
    if (body.displayName !== undefined) patch.display_name = body.displayName;
    if (body.avatarUrl !== undefined) patch.avatar_url = body.avatarUrl;
    if (body.preferences !== undefined) patch.preferences = body.preferences;
    if (Object.keys(patch).length === 0) throw new HttpError(400, "empty_update", "No hay cambios que aplicar");

    const { data, error } = await auth.db
      .from("profiles")
      .update(patch)
      .eq("user_id", auth.userId)
      .select("user_id, display_name, avatar_url, preferences, created_at")
      .single();
    raise(error, { status: 500, code: "profile_update_failed", message: "No se pudo actualizar el perfil" });
    res.json({ profile: data });
  }),
);
