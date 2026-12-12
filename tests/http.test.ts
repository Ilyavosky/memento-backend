import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WORKSPACE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function memberQuery(role: string | null) {
  const builder: Record<string, unknown> = {};
  builder.select = () => builder;
  builder.eq = () => builder;
  builder.maybeSingle = async () => ({ data: role ? { role } : null, error: null });
  return builder;
}

let currentRole: string | null = "viewer";

vi.mock("../src/db/supabase.js", () => ({
  supabaseAdmin: {
    auth: {
      getUser: async (token: string) =>
        token === "good" ? { data: { user: { id: USER, email: "a@b.c" } }, error: null } : { data: { user: null }, error: { message: "bad" } },
    },
  },
  supabaseForUser: () => ({ from: () => memberQuery(currentRole) }),
}));

vi.mock("../src/db/repositories.js", () => ({
  storyPlans: {},
  mediaAnalysis: {},
  renderManifests: {},
  agentRuns: {},
}));

let server: Server;
let base: string;

beforeAll(async () => {
  const { createApp } = await import("../src/app.js");
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

async function call(path: string, init: RequestInit & { token?: string } = {}) {
  const { token, ...rest } = init;
  const response = await fetch(`${base}${path}`, {
    ...rest,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

describe("http wiring", () => {
  it("serves health and 404", async () => {
    expect((await call("/health")).body).toEqual({ status: "ok" });
    expect((await call("/nada")).status).toBe(404);
    expect((await call("/api/nada")).status).toBe(404);
  });

  it("requires a valid token", async () => {
    expect((await call("/api/workspaces")).body.error).toBe("missing_token");
    expect((await call("/api/workspaces", { token: "bad" })).body.error).toBe("invalid_token");
    expect((await call(`/api/workspaces/${WORKSPACE}/assets`)).status).toBe(401);
    expect((await call("/api/invitations/accept", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("validates bodies before touching the database", async () => {
    const created = await call("/api/workspaces", { method: "POST", token: "good", body: JSON.stringify({ name: "" }) });
    expect(created.status).toBe(400);
    expect(created.body.error).toBe("validation_error");
    expect(created.body.issues[0].path).toBe("name");

    const invalid = await call("/api/invitations/accept", { method: "POST", token: "good", body: JSON.stringify({}) });
    expect(invalid.status).toBe(400);
  });

  it("rejects malformed identifiers", async () => {
    expect((await call("/api/workspaces/not-a-uuid", { token: "good" })).body.error).toBe("invalid_id");
  });

  it("hides workspaces from non members", async () => {
    currentRole = null;
    const response = await call(`/api/workspaces/${WORKSPACE}`, { token: "good" });
    expect(response.status).toBe(404);
    expect(response.body.error).toBe("workspace_not_found");
  });

  it("enforces roles", async () => {
    currentRole = "viewer";
    const upload = await call(`/api/workspaces/${WORKSPACE}/assets/uploads`, {
      method: "POST",
      token: "good",
      body: JSON.stringify({ kind: "photo", mimeType: "image/jpeg", sizeBytes: 10 }),
    });
    expect(upload.status).toBe(403);
    expect((await call(`/api/workspaces/${WORKSPACE}/jobs`, { method: "POST", token: "good", body: "{}" })).status).toBe(403);
    expect((await call(`/api/workspaces/${WORKSPACE}/invitations`, { method: "POST", token: "good", body: "{}" })).status).toBe(403);
    expect((await call(`/api/workspaces/${WORKSPACE}/share`, { method: "POST", token: "good", body: "{}" })).status).toBe(403);
    expect((await call("/api/public/stories/short")).status).toBe(404);

    currentRole = "contributor";
    expect((await call(`/api/workspaces/${WORKSPACE}/jobs`, { method: "POST", token: "good", body: "{}" })).status).toBe(403);
    const invalidUpload = await call(`/api/workspaces/${WORKSPACE}/assets/uploads`, {
      method: "POST",
      token: "good",
      body: JSON.stringify({ kind: "photo", mimeType: "video/mp4", sizeBytes: 10 }),
    });
    expect(invalidUpload.status).toBe(400);
  });
});
