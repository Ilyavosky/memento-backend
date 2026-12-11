import type { RequestHandler } from "express";
import { supabaseAdmin, supabaseForUser } from "../db/supabase.js";
import { HttpError } from "../lib/http-error.js";

export const requireAuth: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.header("authorization") ?? "";
    const [scheme, token] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !token) {
      throw new HttpError(401, "missing_token", "Falta el token de acceso");
    }

    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user) {
      throw new HttpError(401, "invalid_token", "Token invalido o expirado");
    }

    req.auth = {
      userId: data.user.id,
      email: data.user.email ?? null,
      accessToken: token,
      db: supabaseForUser(token),
    };
    next();
  } catch (err) {
    next(err);
  }
};
