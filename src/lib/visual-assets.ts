import { supabaseAdmin } from "../db/supabase.js";
import { raise } from "./db-errors.js";

const AVAILABLE_STATUSES = ["uploaded", "analyzing", "ready"] as const;

export async function countAvailableVisualAssets(workspaceId: string, ids?: string[]): Promise<number> {
  if (ids && ids.length === 0) return 0;
  let query = supabaseAdmin
    .from("assets")
    .select("id")
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .in("kind", ["photo", "video"])
    .in("status", [...AVAILABLE_STATUSES]);
  if (ids) query = query.in("id", [...new Set(ids)]);
  const { data, error } = await query;
  raise(error, { status: 500, code: "asset_query_failed", message: "No se pudieron revisar los recuerdos visuales" });
  return new Set((data ?? []).map((row) => row.id)).size;
}
