import type { RequestHandler } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError } from "../lib/http-error.js";
import { raise } from "../lib/db-errors.js";
import { uuidParam } from "../lib/params.js";
import type { WorkspaceRole } from "../types/db.js";

export async function memberRole(db: SupabaseClient, workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
  const { data, error } = await db
    .from("memberships")
    .select("role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .maybeSingle();
  raise(error, { status: 500, code: "membership_query_failed", message: "No se pudo verificar el acceso" });
  return (data?.role as WorkspaceRole | undefined) ?? null;
}

export function requireRole(...allowed: WorkspaceRole[]): RequestHandler {
  return async (req, _res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new HttpError(401, "missing_token", "Falta el token de acceso");
      const workspaceId = uuidParam(req, "workspaceId");
      const role = await memberRole(auth.db, workspaceId, auth.userId);
      if (!role) throw new HttpError(404, "workspace_not_found", "Espacio no encontrado");
      if (allowed.length > 0 && !allowed.includes(role)) {
        throw new HttpError(403, "forbidden", "No tienes permiso para esta accion");
      }
      req.workspace = { id: workspaceId, role };
      next();
    } catch (err) {
      next(err);
    }
  };
}
