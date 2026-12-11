import type { JobRow, WorkspaceRow } from "../types/db.js";

export interface JobContext {
  job: JobRow;
  workspace: WorkspaceRow;
}
