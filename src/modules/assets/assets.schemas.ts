import { z } from "zod";
import { ASSET_RULES, NOTE_MAX_CHARS } from "../../lib/constants.js";

const capturedAtSchema = z.string().datetime({ offset: true });

export const createUploadSchema = z
  .object({
    kind: z.enum(["photo", "video", "audio"]),
    mimeType: z.string().trim().toLowerCase().max(100),
    originalName: z.string().trim().max(255).optional(),
    sizeBytes: z.number().int().positive(),
    contextNote: z.string().trim().max(NOTE_MAX_CHARS).optional(),
    capturedAt: capturedAtSchema.optional(),
    location: z.string().trim().max(120).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const rule = ASSET_RULES[value.kind];
    if (!(value.mimeType in rule.mimes)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["mimeType"], message: "Tipo de archivo no permitido" });
    }
    if (value.sizeBytes > rule.maxBytes) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sizeBytes"], message: "El archivo supera el tamano maximo" });
    }
  });

export const createNoteSchema = z
  .object({
    text: z.string().trim().min(1).max(NOTE_MAX_CHARS),
    capturedAt: capturedAtSchema.optional(),
  })
  .strict();

export const updateAssetSchema = z
  .object({
    contextNote: z.string().trim().max(NOTE_MAX_CHARS).nullable().optional(),
    capturedAt: capturedAtSchema.nullable().optional(),
    location: z.string().trim().max(120).nullable().optional(),
  })
  .strict();
