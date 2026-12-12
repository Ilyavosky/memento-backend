import { z } from "zod";

export const toneSchema = z.enum(["warm", "funny", "nostalgic", "epic", "minimal"]);

export const settingsSchema = z
  .object({
    mode: z.enum(["open", "live"]).optional(),
    eventStartsAt: z.string().datetime({ offset: true }).optional(),
    eventEndsAt: z.string().datetime({ offset: true }).optional(),
    maxPhotosPerMember: z.number().int().min(1).max(20).optional(),
    showDates: z.boolean().optional(),
    showLocations: z.boolean().optional(),
    showAuthors: z.boolean().optional(),
    orientation: z.enum(["vertical", "horizontal", "square"]).optional(),
    maxDurationSeconds: z.number().int().min(10).max(300).optional(),
    music: z.enum(["auto", "off"]).optional(),
    musicPrompt: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((settings, ctx) => {
    if (settings.mode === "live" && !settings.eventStartsAt) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["eventStartsAt"], message: "El evento necesita una hora de inicio" });
    }
    if (settings.mode === "live" && !settings.eventEndsAt) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["eventEndsAt"], message: "El evento necesita una hora de cierre" });
    }
    if (settings.eventStartsAt && settings.eventEndsAt && Date.parse(settings.eventEndsAt) <= Date.parse(settings.eventStartsAt)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["eventEndsAt"], message: "La hora de cierre debe ser posterior al inicio" });
    }
  });

export const createWorkspaceSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).optional(),
    tone: toneSchema.optional(),
    settings: settingsSchema.optional(),
  })
  .strict();

export const updateWorkspaceSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    tone: toneSchema.optional(),
    settings: settingsSchema.optional(),
    status: z.enum(["draft", "collecting", "archived"]).optional(),
  })
  .strict();

export const updateMemberSchema = z
  .object({
    role: z.enum(["editor", "contributor", "viewer"]),
  })
  .strict();
