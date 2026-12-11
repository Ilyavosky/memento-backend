import { Router } from "express";
import { requireAuth } from "../../middleware/auth.js";
import { HttpError } from "../../lib/http-error.js";

export const authRouter = Router();

authRouter.get("/me", requireAuth, async (req, res, next) => {
  try {
    const auth = req.auth!;
    const { data, error } = await auth.db
      .from("profiles")
      .select("id, display_name, avatar_url, preferences, created_at")
      .eq("id", auth.userId)
      .maybeSingle();

    if (error) throw new HttpError(500, "profile_query_failed", "No se pudo leer el perfil");
    if (!data) throw new HttpError(404, "profile_not_found", "Perfil no encontrado");

    res.json({ profile: data, email: auth.email });
  } catch (err) {
    next(err);
  }
});
