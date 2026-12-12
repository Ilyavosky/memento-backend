import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkspaceRole } from "./db.js";

declare global {
  namespace Express {
    interface Request {
      auth?: {
        userId: string;
        email: string | null;
        accessToken: string;
        db: SupabaseClient;
      };
      workspace?: {
        id: string;
        role: WorkspaceRole;
      };
    }
  }
}

export {};
