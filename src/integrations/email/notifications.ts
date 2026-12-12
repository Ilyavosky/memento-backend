import { env } from "../../config/env.js";
import { supabaseAdmin } from "../../db/supabase.js";
import { mapPool } from "../../lib/pool.js";
import type { JobContext } from "../../orchestrator/context.js";
import { isEmailConfigured, sendStoryPlanReadyEmail, sendStoryReadyEmail } from "./resend.js";

async function resolveUserEmail(userId: string): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (error || !data.user?.email) return null;
    return data.user.email;
  } catch {
    return null;
  }
}

export async function notifyStoryPlanReady(
  ctx: JobContext,
  details: { storyTitle: string; momentCount: number; planVersion: number },
): Promise<void> {
  if (!isEmailConfigured()) return;
  try {
    const ownerEmail = await resolveUserEmail(ctx.workspace.owner_id);
    if (!ownerEmail) return;
    const workspaceUrl = `${env.APP_URL.replace(/\/+$/, "")}/?workspaceId=${encodeURIComponent(ctx.workspace.id)}&tab=curation`;
    await sendStoryPlanReadyEmail(
      ownerEmail,
      {
        workspaceName: ctx.workspace.name,
        storyTitle: details.storyTitle,
        momentCount: details.momentCount,
        workspaceUrl,
      },
      `story-plan-${ctx.workspace.id}-v${details.planVersion}`,
    );
  } catch (err) {
    console.error("notifyStoryPlanReady error", err instanceof Error ? err.message : err);
  }
}

export async function notifyStoryReady(
  ctx: JobContext,
  details: { storyTitle: string; momentCount: number; hasVideo: boolean; hasCollage: boolean; hasCover: boolean },
): Promise<void> {
  if (!isEmailConfigured()) return;
  try {
    const { data, error } = await supabaseAdmin
      .from("memberships")
      .select("user_id")
      .eq("workspace_id", ctx.workspace.id);
    if (error) return;

    const userIds = [
      ...new Set([
        ctx.workspace.owner_id,
        ...((data ?? []) as Array<{ user_id: string }>).map((row) => row.user_id),
      ]),
    ];

    const workspaceUrl = `${env.APP_URL.replace(/\/+$/, "")}/?workspaceId=${encodeURIComponent(ctx.workspace.id)}&tab=outputs`;
    await mapPool(userIds.slice(0, 50), 3, async (userId) => {
      const email = await resolveUserEmail(userId);
      if (!email) return;
      await sendStoryReadyEmail(
        email,
        {
          workspaceName: ctx.workspace.name,
          storyTitle: details.storyTitle,
          momentCount: details.momentCount,
          hasVideo: details.hasVideo,
          hasCollage: details.hasCollage,
          hasCover: details.hasCover,
          workspaceUrl,
        },
        `story-ready-${ctx.job.id}-${userId}`,
      );
    });
  } catch (err) {
    console.error("notifyStoryReady error", err instanceof Error ? err.message : err);
  }
}
