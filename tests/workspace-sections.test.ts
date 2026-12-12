import { describe, expect, it, vi } from "vitest";
import { currentJob, loadWorkspaceSections } from "../../Memento-frontend/src/lib/workspace-sections";
import type { WorkspaceSections } from "../../Memento-frontend/src/lib/workspace-sections";
import type { Job } from "../../Memento-frontend/src/lib/api";

function job(id: string, status: Job["status"], stage: Job["stage"] = "analysis"): Job {
  return { id, status, stage, progress: 0, error: null, workspace_id: "space", created_at: "", updated_at: "", attempt: 0, max_attempts: 3, scheduled_at: "", started_at: null, locked_at: null };
}

describe("workspace progress refresh", () => {
  it("publishes jobs while the story query is still pending", async () => {
    let finishPlan!: (plan: null) => void;
    const pendingPlan = new Promise<null>((resolve) => { finishPlan = resolve; });
    let snapshot: Partial<WorkspaceSections> = {};
    const failedJob = { ...job("analysis", "failed"), error: "MongoDB unavailable" };
    const publish = (patch: Partial<WorkspaceSections>) => { snapshot = { ...snapshot, ...patch }; };
    const refresh = loadWorkspaceSections({ assets: Promise.resolve([]), jobs: Promise.resolve([failedJob]), plan: pendingPlan, deliverables: Promise.resolve([]) }, publish, vi.fn());
    await Promise.resolve();
    expect(snapshot.jobs).toEqual([failedJob]);
    expect(snapshot.plan).toBeUndefined();
    finishPlan(null);
    await refresh;
    expect(snapshot.plan).toBeNull();
  });

  it("keeps current job errors visible even when loading the story fails", async () => {
    let snapshot: Partial<WorkspaceSections> = { jobs: [job("old", "running")] };
    const error = new Error("Story unavailable");
    const onError = vi.fn();
    await loadWorkspaceSections({ assets: Promise.resolve([]), jobs: Promise.resolve([job("latest", "failed")]), plan: Promise.reject(error), deliverables: Promise.resolve([]) }, (patch) => { snapshot = { ...snapshot, ...patch }; }, onError);
    expect(snapshot.jobs?.[0]?.status).toBe("failed");
    expect(onError).toHaveBeenCalledWith(error);
  });

  it("does not erase a previously loaded section when its refresh fails", async () => {
    const existingJobs = [job("last-known", "running")];
    let snapshot: Partial<WorkspaceSections> = { jobs: existingJobs };
    await loadWorkspaceSections({ assets: Promise.resolve([]), jobs: Promise.reject(new Error("offline")), plan: Promise.resolve(null), deliverables: Promise.resolve([]) }, (patch) => { snapshot = { ...snapshot, ...patch }; }, vi.fn());
    expect(snapshot.jobs).toBe(existingJobs);
    expect(snapshot.assets).toEqual([]);
  });
});

describe("current process selection", () => {
  it("shows the running content job instead of a newer finished or backup task", () => {
    const running = job("analysis", "running");
    expect(currentJob([job("backup", "running", "drive_backup"), job("finished", "succeeded"), running])).toBe(running);
  });

  it("prioritizes pending content over a backup", () => {
    const queued = job("story", "queued", "storyboard");
    expect(currentJob([job("backup", "running", "drive_backup"), queued])).toBe(queued);
  });

  it("shows a terminal state when there are no active jobs", () => {
    const failed = job("latest", "failed");
    expect(currentJob([failed, job("previous", "succeeded")])).toBe(failed);
    expect(currentJob([])).toBeNull();
  });
});
