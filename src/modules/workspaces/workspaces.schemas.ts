import { z } from "zod";

export const toneSchema = z.enum(["warm", "funny", "nostalgic", "epic", "minimal"]);

export const settingsSchema = z
  .object({
    autoApprove: z.boolean().optional(),
    orientation: z.enum(["vertical", "horizontal", "square"]).optional(),
    maxDurationSeconds: z.number().int().min(10).max(300).optional(),
    music: z.enum(["auto", "off"]).optional(),
    musicPrompt: z.string().trim().max(500).optional(),
  })
  .strict();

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
