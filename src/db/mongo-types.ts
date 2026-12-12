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
  focus?: { x: number; y: number };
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
  headline?: string;
  sources: string[];
  uncertainFields: string[];
  excluded?: boolean;
}

export type DesignTransition = "fade" | "slide" | "zoom" | "wipe" | "carousel" | "none";
export type MomentLayout = "single" | "stack" | "burst";
export type TextStyle = "caption" | "headline" | "none";
export type ColorGrade = "none" | "muted" | "boost";
export type ArtDirectionStyle = "scrapbook" | "editorial" | "film35mm" | "poster" | "minimal-grid";

export interface BespokeSticker {
  id: string;
  name: string;
  label: string;
  svgMarkup: string;
  accentColor: string;
}

export interface ArtDirection {
  style: ArtDirectionStyle;
  displayFont: string;
  handFont: string;
  monoFont: string;
  bodyFont: string;
  canvasColor: string;
  inkColor: string;
  primaryAccent: string;
  secondaryAccent: string;
  tertiaryAccent: string;
  albumSubtitle: string;
  moodTags: string[];
  stickerSet: BespokeSticker[];
  momentNotes: Record<string, string>;
  captionHighlights: Record<string, string>;
}

export interface PlanVoiceover {
  momentId: string;
  r2Key: string;
  durationSeconds?: number;
  voice?: string;
}

export interface VisualCritique {
  passed: boolean;
  score: number;
  summary: string;
  highlights: string[];
  issues: string[];
  refined: boolean;
}

export interface MusicBrief {
  genre: string;
  mood: string;
  bpm: number;
  key: string;
  instruments: string[];
  arc: Array<{ section: "intro" | "build" | "peak" | "outro"; description: string }>;
  avoid: string[];
  vocals: boolean;
  userRequest: string | null;
}

export interface PlanMusic {
  brief: MusicBrief;
  r2Key?: string;
  durationSeconds?: number;
  model?: string;
}

export interface PlanDesignMoment {
  id: string;
  durationSeconds: number;
  transition: DesignTransition;
  beats?: number;
  layout?: MomentLayout;
  textStyle?: TextStyle;
  flash?: boolean;
  punchIn?: boolean;
}

export interface PlanDesign {
  orientation: Orientation;
  coverMediaId: string | null;
  moments: PlanDesignMoment[];
  bpm?: number;
  teaserMediaIds?: string[];
  grade?: ColorGrade;
  music?: PlanMusic;
  artDirection?: ArtDirection;
  voiceovers?: PlanVoiceover[];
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

export function renderablePlan(plan: StoryPlanDoc): StoryPlanDoc {
  const moments = plan.moments.filter((moment) => !moment.excluded);
  const activeIds = new Set(moments.map((moment) => moment.id));
  return {
    ...plan,
    moments,
    design: { ...plan.design, moments: plan.design.moments.filter((moment) => activeIds.has(moment.id)) },
  };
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
