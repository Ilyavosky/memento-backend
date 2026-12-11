import { describe, expect, it } from "vitest";
import { createNoteSchema, createUploadSchema } from "../src/modules/assets/assets.schemas.js";
import { createWorkspaceSchema, updateWorkspaceSchema } from "../src/modules/workspaces/workspaces.schemas.js";
import { raise } from "../src/lib/db-errors.js";
import { HttpError } from "../src/lib/http-error.js";
import { mapPool } from "../src/lib/pool.js";

const fallback = { status: 500, code: "fallback", message: "fallo" };

function status(error: { message?: string; code?: string }): { status: number; code: string } {
  try {
    raise(error, fallback);
  } catch (err) {
    const http = err as HttpError;
    return { status: http.status, code: http.code };
  }
  throw new Error("no lanzo");
}

describe("upload validation", () => {
  const valid = { kind: "photo", mimeType: "image/jpeg", sizeBytes: 1000 };

  it("accepts allowed files", () => {
    expect(createUploadSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects wrong mime for the kind and oversized files", () => {
    expect(createUploadSchema.safeParse({ ...valid, mimeType: "video/mp4" }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...valid, mimeType: "image/heic" }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...valid, sizeBytes: 26 * 1024 * 1024 }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...valid, sizeBytes: 0 }).success).toBe(false);
    expect(createUploadSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });

  it("normalizes the mime type and validates dates", () => {
    const parsed = createUploadSchema.parse({ ...valid, mimeType: "IMAGE/JPEG", capturedAt: "2026-01-01T10:00:00Z" });
    expect(parsed.mimeType).toBe("image/jpeg");
    expect(createUploadSchema.safeParse({ ...valid, capturedAt: "ayer" }).success).toBe(false);
  });

  it("limits notes", () => {
    expect(createNoteSchema.safeParse({ text: "hola" }).success).toBe(true);
    expect(createNoteSchema.safeParse({ text: "" }).success).toBe(false);
    expect(createNoteSchema.safeParse({ text: "a".repeat(1001) }).success).toBe(false);
  });
});

describe("workspace validation", () => {
  it("validates creation", () => {
    expect(createWorkspaceSchema.safeParse({ name: "Viaje", tone: "warm", settings: { autoApprove: false } }).success).toBe(true);
    expect(createWorkspaceSchema.safeParse({ name: "" }).success).toBe(false);
    expect(createWorkspaceSchema.safeParse({ name: "x", tone: "angry" }).success).toBe(false);
    expect(createWorkspaceSchema.safeParse({ name: "x", owner_id: "otro" }).success).toBe(false);
    expect(createWorkspaceSchema.safeParse({ name: "x", settings: { maxDurationSeconds: 5 } }).success).toBe(false);
  });

  it("does not let clients set system statuses", () => {
    expect(updateWorkspaceSchema.safeParse({ status: "collecting" }).success).toBe(true);
    expect(updateWorkspaceSchema.safeParse({ status: "ready" }).success).toBe(false);
    expect(updateWorkspaceSchema.safeParse({ status: "processing" }).success).toBe(false);
  });
});

describe("raise", () => {
  it("maps database errors to http errors", () => {
    expect(status({ message: "invalid_invitation" })).toEqual({ status: 404, code: "invalid_invitation" });
    expect(status({ message: "expired_invitation" })).toEqual({ status: 410, code: "expired_invitation" });
    expect(status({ message: "email_mismatch", code: "42501" })).toEqual({ status: 403, code: "email_mismatch" });
    expect(status({ message: "x", code: "42501" })).toEqual({ status: 403, code: "forbidden" });
    expect(status({ message: "x", code: "23505" })).toEqual({ status: 409, code: "conflict" });
    expect(status({ message: "x", code: "PGRST116" })).toEqual({ status: 404, code: "not_found" });
    expect(status({ message: "x", code: "23514" })).toEqual({ status: 400, code: "invalid_data" });
  });

  it("falls back for unknown errors and ignores empty ones", () => {
    expect(status({ message: "boom", code: "XX000" })).toEqual({ status: 500, code: "fallback" });
    expect(() => raise(null, fallback)).not.toThrow();
  });
});

describe("mapPool", () => {
  it("keeps order and respects the limit", async () => {
    let running = 0;
    let peak = 0;
    const result = await mapPool([1, 2, 3, 4, 5, 6], 2, async (value) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return value * 2;
    });
    expect(result).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBe(2);
  });
});
