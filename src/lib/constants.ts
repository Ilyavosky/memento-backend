import type { AssetKind } from "../types/db.js";

const MB = 1024 * 1024;

export interface AssetRule {
  mimes: Record<string, string>;
  maxBytes: number;
}

export const ASSET_RULES: Record<Exclude<AssetKind, "note">, AssetRule> = {
  photo: {
    mimes: { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" },
    maxBytes: 25 * MB,
  },
  video: {
    mimes: { "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm" },
    maxBytes: 500 * MB,
  },
  audio: {
    mimes: {
      "audio/mpeg": ".mp3",
      "audio/mp4": ".m4a",
      "audio/wav": ".wav",
      "audio/webm": ".webm",
      "audio/ogg": ".ogg",
    },
    maxBytes: 50 * MB,
  },
};

export const UPLOAD_URL_TTL_SECONDS = 900;
export const READ_URL_TTL_SECONDS = 900;
export const RENDER_SOURCE_URL_TTL_SECONDS = 3600;
export const INLINE_ANALYSIS_LIMIT_BYTES = 15 * MB;
export const NOTE_MAX_CHARS = 1000;
export const DEFAULT_MAX_DURATION_SECONDS = 60;
export const AGENT_RUN_RETENTION_DAYS = 30;
export const ANALYSIS_RETENTION_DAYS = 90;
