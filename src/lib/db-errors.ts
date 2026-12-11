import { HttpError } from "./http-error.js";

interface DbError {
  message?: string;
  code?: string;
}

interface Fallback {
  status: number;
  code: string;
  message: string;
}

const KNOWN_MESSAGES: Array<[string, number, string]> = [
  ["invalid_invitation", 404, "La invitacion no es valida"],
  ["expired_invitation", 410, "La invitacion expiro"],
  ["email_mismatch", 403, "La invitacion es para otro correo"],
  ["invalid_role", 400, "Rol invalido"],
  ["invalid_ttl", 400, "Vigencia invalida"],
  ["not_authenticated", 401, "Sesion no valida"],
];

export function raise(error: DbError | null | undefined, fallback: Fallback): void {
  if (!error) return;
  const message = error.message ?? "";
  for (const [key, status, text] of KNOWN_MESSAGES) {
    if (message.includes(key)) throw new HttpError(status, key, text);
  }
  if (message.includes("forbidden") || error.code === "42501") {
    throw new HttpError(403, "forbidden", "No tienes permiso para esta accion");
  }
  if (error.code === "23505") throw new HttpError(409, "conflict", "El recurso ya existe");
  if (error.code === "PGRST116") throw new HttpError(404, "not_found", "Recurso no encontrado");
  if (["23514", "23502", "22023", "22P02", "23503"].includes(error.code ?? "")) {
    throw new HttpError(400, "invalid_data", "Datos invalidos");
  }
  console.error(error);
  throw new HttpError(fallback.status, fallback.code, fallback.message);
}
