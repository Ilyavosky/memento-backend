import type { Request } from "express";
import { z } from "zod";
import { HttpError } from "./http-error.js";

const uuidSchema = z.string().uuid();

export function uuidParam(req: Request, name: string): string {
  const value = req.params[name];
  if (!value || !uuidSchema.safeParse(value).success) {
    throw new HttpError(400, "invalid_id", "Identificador invalido");
  }
  return value.toLowerCase();
}

export function intQuery(req: Request, name: string, fallback: number, min: number, max: number): number {
  const raw = req.query[name];
  if (typeof raw !== "string") return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
