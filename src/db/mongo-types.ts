import type { AssetKind, AgentName, EventStatus, Orientation, Tone } from "../types/db.js";

export interface MediaAnalysisDoc {
  workspaceId: string;
  mediaId: string;
  jobId: string;
  version: number;
  kind: AssetKind;
  description: string;
  transcript?: string;
  capturedAt: {
    value: Date | null;
    source: "exif" | "user" | "filename" | "inferred" | "unknown";
    confidence?: number;
  };
  quality?: { sharpness: number; exposure: number; issues: string[] };
  duplicateOfMediaId: string | null;
  contentHash?: string;
  tags: string[];
  uncertainFields: string[];
  model: { provider: string; name: string };
  promptVersion: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface PlanMoment {
  id: string;
  title: string;
  startsAt: Date | null;
  mediaIds: string[];
  narration: string;
  sources: string[];
  uncertainFields: string[];
}

export interface PlanDesign {
  orientation: Orientation;
  coverMediaId: string | null;
  moments: Array<{ id: string; durationSeconds: number; transition: "fade" | "slide" | "zoom" | "none" }>;
}

export interface StoryPlanDoc {
  workspaceId: string;
  jobId: string;
  version: number;
  status: "draft" | "approved" | "superseded";
  tone: Tone;
  title: string;
  moments: PlanMoment[];
  design: PlanDesign;
  approval?: { by: string; at: Date };
  createdAt: Date;
  updatedAt: Date;
}

export interface RenderManifestDoc {
  workspaceId: string;
  jobId: string;
  planVersion: number;
  version: number;
  provider: "shotstack";
  timeline: Record<string, unknown>;
  output: {
    format: "mp4";
    orientation: Orientation;
    resolution: "sd" | "hd" | "1080";
    maxDurationSeconds: number;
  };
  render: {
    status: "queued" | "rendering" | "done" | "failed";
    providerRenderId: string | null;
    progress: number;
    url: string | null;
    error: string | null;
    finishedAt: Date | null;
  };
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentRunDoc {
  workspaceId: string;
  jobId: string;
  agent: AgentName;
  status: EventStatus;
  model: { provider: string; name: string };
  promptVersion: string;
  inputRefs?: string[];
  output?: Record<string, unknown>;
  validation?: { passed: boolean; errors?: string[] };
  tokens?: { input: number; output: number };
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs?: number;
  expiresAt: Date;
}
