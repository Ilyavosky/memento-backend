export type WorkspaceRole = "owner" | "editor" | "contributor" | "viewer";
export type Tone = "warm" | "funny" | "nostalgic" | "epic" | "minimal";
export type WorkspaceStatus = "draft" | "collecting" | "processing" | "ready" | "archived";
export type AssetKind = "photo" | "video" | "audio" | "note";
export type AssetStatus = "pending" | "uploaded" | "analyzing" | "ready" | "failed";
export type JobStage = "analysis" | "storyboard" | "render" | "delivery" | "drive_backup";
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type AgentName = "curator" | "narrator" | "designer" | "editor" | "reviewer";
export type EventStatus = "started" | "succeeded" | "failed" | "skipped";
export type DeliverableKind = "video" | "collage" | "timeline" | "cover";
export type Orientation = "vertical" | "horizontal" | "square";

export interface WorkspaceSettings {
  mode?: "open" | "live";
  eventStartsAt?: string;
  eventEndsAt?: string;
  maxPhotosPerMember?: number;
  showDates?: boolean;
  showLocations?: boolean;
  showAuthors?: boolean;
  orientation?: Orientation;
  maxDurationSeconds?: number;
  music?: "auto" | "off";
  musicPrompt?: string;
  publicShareEnabled?: boolean;
  publicShareToken?: string | null;
  assetLocations?: Record<string, string>;
}

export interface WorkspaceRow {
  id: string;
  owner_id: string;
  name: string;
  description: string | null;
  tone: Tone;
  status: WorkspaceStatus;
  settings: WorkspaceSettings;
  max_assets: number;
  max_renders: number;
  created_at: string;
  updated_at: string;
}

export interface AssetRow {
  id: string;
  workspace_id: string;
  uploaded_by: string;
  kind: AssetKind;
  mime_type: string;
  original_name: string | null;
  size_bytes: number;
  r2_key: string | null;
  drive_file_id?: string | null;
  drive_backup_status?: "not_requested" | "pending" | "succeeded" | "failed";
  drive_backup_error?: string | null;
  drive_backed_up_at?: string | null;
  status: AssetStatus;
  captured_at: string | null;
  context_note: string | null;
  failure_reason: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface JobRow {
  id: string;
  workspace_id: string;
  requested_by: string;
  stage: JobStage;
  status: JobStatus;
  progress: number;
  attempt: number;
  max_attempts: number;
  payload: Record<string, unknown>;
  idempotency_key: string | null;
  error: string | null;
  locked_by: string | null;
  locked_at: string | null;
  scheduled_at: string;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeliverableRow {
  id: string;
  workspace_id: string;
  job_id: string | null;
  kind: DeliverableKind;
  status: "pending" | "ready" | "failed";
  version: number;
  mime_type: string | null;
  size_bytes: number | null;
  r2_key: string | null;
  drive_file_id?: string | null;
  drive_backup_status?: "not_requested" | "pending" | "succeeded" | "failed";
  drive_backup_error?: string | null;
  drive_backed_up_at?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}
