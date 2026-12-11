import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  APP_URL: z.string().url().default("http://localhost:5173"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().default("recuerdos"),
  R2_ACCOUNT_ID: z.string().min(1),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().min(1),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-3.5-flash"),
  GEMINI_FALLBACK_MODEL: z.string().default("gemini-3.5-flash-lite"),
  SHOTSTACK_API_KEY: z.string().optional(),
  SHOTSTACK_ENV: z.enum(["stage", "v1"]).default("stage"),
  SHOTSTACK_RESOLUTION: z.enum(["hd", "1080"]).default("hd"),
  MUSIC_MODEL: z.string().default("lyria-3.5"),
  MUSIC_FALLBACK_MODEL: z.string().default("lyria-3-clip-preview"),
  MUSIC_VOLUME: z.coerce.number().min(0).max(1).default(0.35),
  LAYOUT_STACK: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
  MUSIC_URL: z.string().optional(),
  MUSIC_R2_KEY: z.string().optional(),
  STABILITY_API_KEY: z.string().optional(),
  DRIVE_CLIENT_ID: z.string().optional(),
  DRIVE_CLIENT_SECRET: z.string().optional(),
  DRIVE_REDIRECT_URI: z.string().url().optional(),
  DRIVE_TOKEN_ENCRYPTION_KEY: z.string().optional(),
  WORKER_IN_PROCESS: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  WORKER_ID: z.string().default(`worker-${process.pid}`),
});

export const env = schema.parse(process.env);
