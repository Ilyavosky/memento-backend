import type { ObjectId } from "mongodb";
import { getDb } from "./mongo.js";
import type {
  AgentRunDoc,
  MediaAnalysisDoc,
  PlanMusic,
  PlanVoiceover,
  RenderManifestDoc,
  StoryPlanDoc,
} from "./mongo-types.js";

async function collection<T extends object>(name: string) {
  return (await getDb()).collection<T>(name);
}

export const mediaAnalysis = {
  async hasAnalysis(mediaId: string): Promise<boolean> {
    const docs = await collection<MediaAnalysisDoc>("media_analysis");
    return (await docs.countDocuments({ mediaId }, { limit: 1 })) > 0;
  },

  async nextVersion(mediaId: string): Promise<number> {
    const docs = await collection<MediaAnalysisDoc>("media_analysis");
    const latest = await docs.find({ mediaId }).sort({ version: -1 }).limit(1).toArray();
    return (latest[0]?.version ?? 0) + 1;
  },

  async findByHash(workspaceId: string, contentHash: string): Promise<MediaAnalysisDoc | null> {
    const docs = await collection<MediaAnalysisDoc>("media_analysis");
    return docs.findOne({ workspaceId, contentHash, duplicateOfMediaId: null });
  },

  async insert(doc: MediaAnalysisDoc): Promise<void> {
    const docs = await collection<MediaAnalysisDoc>("media_analysis");
    await docs.insertOne(doc);
  },

  async latestForMedia(workspaceId: string, mediaIds: string[]): Promise<MediaAnalysisDoc[]> {
    if (mediaIds.length === 0) return [];
    const docs = await collection<MediaAnalysisDoc>("media_analysis");
    const all = await docs.find({ workspaceId, mediaId: { $in: mediaIds } }).sort({ version: -1 }).toArray();
    const seen = new Set<string>();
    const latest: MediaAnalysisDoc[] = [];
    for (const doc of all) {
      if (seen.has(doc.mediaId)) continue;
      seen.add(doc.mediaId);
      latest.push(doc);
    }
    return latest;
  },
};

export const storyPlans = {
  async nextVersion(workspaceId: string): Promise<number> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    const latest = await docs.find({ workspaceId }).sort({ version: -1 }).limit(1).toArray();
    return (latest[0]?.version ?? 0) + 1;
  },

  async insertDraft(doc: StoryPlanDoc): Promise<void> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    await docs.updateMany(
      { workspaceId: doc.workspaceId, status: { $in: ["draft", "approved"] } },
      { $set: { status: "superseded", updatedAt: new Date() } },
    );
    await docs.insertOne(doc);
  },

  async latest(workspaceId: string): Promise<StoryPlanDoc | null> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    const latest = await docs.find({ workspaceId }).sort({ version: -1 }).limit(1).toArray();
    return latest[0] ?? null;
  },

  async latestApproved(workspaceId: string): Promise<StoryPlanDoc | null> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    const latest = await docs.find({ workspaceId, status: "approved" }).sort({ version: -1 }).limit(1).toArray();
    return latest[0] ?? null;
  },

  async setMusic(workspaceId: string, version: number, music: PlanMusic): Promise<void> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    await docs.updateOne({ workspaceId, version }, { $set: { "design.music": music, updatedAt: new Date() } });
  },

  async setVoiceovers(workspaceId: string, version: number, voiceovers: PlanVoiceover[]): Promise<void> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    await docs.updateOne({ workspaceId, version }, { $set: { "design.voiceovers": voiceovers, updatedAt: new Date() } });
  },

  async approve(workspaceId: string, version: number, userId: string): Promise<boolean> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    const now = new Date();
    const result = await docs.updateOne(
      { workspaceId, version, status: "draft" },
      { $set: { status: "approved", approval: { by: userId, at: now }, updatedAt: now } },
    );
    return result.modifiedCount === 1;
  },

  async updateDraft(
    workspaceId: string,
    version: number,
    patch: { title?: string; moments?: StoryPlanDoc["moments"] },
  ): Promise<boolean> {
    const docs = await collection<StoryPlanDoc>("story_plans");
    const set: Record<string, unknown> = { updatedAt: new Date() };
    if (patch.title !== undefined) set.title = patch.title;
    if (patch.moments !== undefined) set.moments = patch.moments;
    const result = await docs.updateOne({ workspaceId, version, status: "draft" }, { $set: set });
    return result.matchedCount === 1;
  },
};

export const renderManifests = {
  async nextVersion(workspaceId: string): Promise<number> {
    const docs = await collection<RenderManifestDoc>("render_manifests");
    const latest = await docs.find({ workspaceId }).sort({ version: -1 }).limit(1).toArray();
    return (latest[0]?.version ?? 0) + 1;
  },

  async insert(doc: RenderManifestDoc): Promise<ObjectId> {
    const docs = await collection<RenderManifestDoc>("render_manifests");
    const result = await docs.insertOne(doc);
    return result.insertedId as unknown as ObjectId;
  },

  async setRender(id: ObjectId, render: Partial<RenderManifestDoc["render"]>): Promise<void> {
    const docs = await collection<RenderManifestDoc>("render_manifests");
    const set: Record<string, unknown> = { updatedAt: new Date() };
    for (const [key, value] of Object.entries(render)) set[`render.${key}`] = value;
    await docs.updateOne({ _id: id } as never, { $set: set });
  },

  async latestDone(workspaceId: string): Promise<(RenderManifestDoc & { _id: ObjectId }) | null> {
    const docs = await collection<RenderManifestDoc>("render_manifests");
    const latest = await docs
      .find({ workspaceId, "render.status": "done" })
      .sort({ version: -1 })
      .limit(1)
      .toArray();
    return (latest[0] as (RenderManifestDoc & { _id: ObjectId }) | undefined) ?? null;
  },
};

export const agentRuns = {
  async start(doc: AgentRunDoc): Promise<ObjectId> {
    const docs = await collection<AgentRunDoc>("agent_runs");
    const result = await docs.insertOne(doc);
    return result.insertedId as unknown as ObjectId;
  },

  async finish(id: ObjectId, patch: Partial<AgentRunDoc>): Promise<void> {
    const docs = await collection<AgentRunDoc>("agent_runs");
    await docs.updateOne({ _id: id } as never, { $set: patch });
  },

  async listForJob(workspaceId: string, jobId: string): Promise<AgentRunDoc[]> {
    const docs = await collection<AgentRunDoc>("agent_runs");
    return docs.find({ workspaceId, jobId }).sort({ startedAt: 1 }).toArray();
  },
};
