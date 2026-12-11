import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  workspace: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  asset: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  uploader: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  role: "owner" as string | null,
  assetWorkspace: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  deleted: false,
  updates: [] as Array<{ patch: Record<string, unknown>; filters: Record<string, unknown> }>,
}));

vi.mock("../src/db/supabase.js", () => ({
  supabaseAdmin: {
    auth: {
      getUser: async (token: string) => ({ data: { user: token === "good" ? { id: state.user } : null }, error: null }),
    },
    from: (table: string) => {
      if (table !== "assets") throw new Error("Unexpected admin table");
      const filters: Record<string, unknown> = {};
      let patch: Record<string, unknown> | undefined;
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => { filters[key] = value; return query; },
        is: (key: string, value: unknown) => { filters[key] = value; return query; },
        update: (value: Record<string, unknown>) => { patch = value; return query; },
        maybeSingle: async () => {
          const visible = filters.id === state.asset && filters.workspace_id === state.assetWorkspace && !state.deleted;
          if (!visible) return { data: null, error: null };
          if (patch) {
            state.updates.push({ patch, filters });
            state.deleted = true;
            return { data: { id: state.asset }, error: null };
          }
          return { data: { id: state.asset, workspace_id: state.assetWorkspace, uploaded_by: state.uploader }, error: null };
        },
      };
      return query;
    },
  },
  supabaseForUser: () => ({
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        update: () => query,
        maybeSingle: async () => ({ data: state.role ? { role: state.role } : null, error: null }),
        // Reproduce a denied user update, even without a RETURNING clause.
        then: (resolve: (result: unknown) => unknown) => resolve({ data: null, error: { code: "42501", message: "new row violates row-level security policy" } }),
      };
      if (table !== "memberships" && table !== "assets") throw new Error("Unexpected user table");
      return query;
    },
  }),
}));

vi.mock("../src/integrations/storage/r2.js", () => ({
  assetKey: vi.fn(), deleteObjects: vi.fn(), headObject: vi.fn(), signedDownloadUrl: vi.fn(), signedUploadUrl: vi.fn(),
}));
vi.mock("../src/orchestrator/queue.js", () => ({ enqueueJob: vi.fn(), hasActiveContentJobs: vi.fn() }));
vi.mock("../src/integrations/drive/client.js", () => ({ driveConnectionExists: vi.fn() }));

let server: Server;
let base: string;

beforeAll(async () => {
  const { assetsRouter } = await import("../src/modules/assets/assets.routes.js");
  const { errorHandler } = await import("../src/middleware/error-handler.js");
  const app = express();
  app.use("/api/workspaces/:workspaceId/assets", assetsRouter);
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
beforeEach(() => {
  state.role = "owner";
  state.uploader = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  state.assetWorkspace = state.workspace;
  state.deleted = false;
  state.updates = [];
});

function remove(token = "good", workspace = state.workspace) {
  return fetch(`${base}/api/workspaces/${workspace}/assets/${state.asset}`, {
    method: "DELETE", headers: { Authorization: `Bearer ${token}` },
  });
}

describe("asset soft deletion authorization", () => {
  it.each(["owner", "editor"])("allows %s to remove another member's asset despite user RLS tombstone restrictions", async (role) => {
    state.role = role;
    expect((await remove()).status).toBe(204);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]!.filters).toEqual({ id: state.asset, workspace_id: state.workspace, deleted_at: null });
    expect(state.updates[0]!.patch.deleted_at).toEqual(expect.any(String));
  });

  it("allows a contributor to remove their own asset", async () => {
    state.role = "contributor";
    state.uploader = state.user;
    expect((await remove()).status).toBe(204);
  });

  it("rejects contributors removing someone else's asset", async () => {
    state.role = "contributor";
    expect((await remove()).status).toBe(403);
    expect(state.updates).toHaveLength(0);
  });

  it("rejects viewers even when they previously uploaded the asset", async () => {
    state.role = "viewer";
    state.uploader = state.user;
    expect((await remove()).status).toBe(403);
    expect(state.updates).toHaveLength(0);
  });

  it("rejects nonmembers even when they uploaded the asset", async () => {
    state.role = null;
    state.uploader = state.user;
    expect((await remove()).status).toBe(404);
    expect(state.updates).toHaveLength(0);
  });

  it("does not remove an asset belonging to another workspace", async () => {
    state.assetWorkspace = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    expect((await remove()).status).toBe(404);
    expect(state.updates).toHaveLength(0);
  });

  it("rejects an invalid session before updating", async () => {
    expect((await remove("invalid")).status).toBe(401);
    expect(state.updates).toHaveLength(0);
  });

  it("does not update an already deleted asset", async () => {
    state.deleted = true;
    expect((await remove()).status).toBe(404);
    expect(state.updates).toHaveLength(0);
  });
});
