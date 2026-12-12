import { createRequire } from "node:module";
import { BSON } from "mongodb";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { resolveCapturedAt } from "../src/agents/curator/curator.js";
import { normalizeDesign } from "../src/agents/designer/designer.js";
import { toPlanMoments } from "../src/agents/narrator/narrator.js";
import { buildEdit } from "../src/integrations/shotstack/edit.js";

const require = createRequire(import.meta.url);

type Schema = Record<string, any>;

function bsonTypeOf(value: unknown): string[] {
  if (value === null) return ["null"];
  if (value instanceof BSON.Int32) return ["int"];
  if (value instanceof BSON.Long) return ["long"];
  if (value instanceof BSON.Double) return ["double"];
  if (value instanceof Date) return ["date"];
  if (Array.isArray(value)) return ["array"];
  if (typeof value === "string") return ["string"];
  if (typeof value === "boolean") return ["bool"];
  if (typeof value === "object") return ["object"];
  return [typeof value];
}

function numeric(value: unknown): number | null {
  if (value instanceof BSON.Int32 || value instanceof BSON.Double) return value.valueOf();
  if (value instanceof BSON.Long) return value.toNumber();
  return null;
}

function validate(value: unknown, schema: Schema, path: string, errors: string[]): void {
  if (schema.bsonType) {
    const accepted: string[] = Array.isArray(schema.bsonType) ? schema.bsonType : [schema.bsonType];
    if (!bsonTypeOf(value).some((type) => accepted.includes(type))) {
      errors.push(`${path}: tipo ${bsonTypeOf(value)[0]} no esta en ${accepted.join("|")}`);
      return;
    }
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: ${String(value)} fuera del enum`);
  if (typeof value === "string") {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: no cumple el patron`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: demasiado largo`);
  }
  const num = numeric(value);
  if (num !== null) {
    if (schema.minimum !== undefined && num < schema.minimum) errors.push(`${path}: menor al minimo`);
    if (schema.maximum !== undefined && num > schema.maximum) errors.push(`${path}: mayor al maximo`);
  }
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: demasiados elementos`);
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: muy pocos elementos`);
    if (schema.items) value.forEach((item, index) => validate(item, schema.items, `${path}[${index}]`, errors));
  }
  if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date) && bsonTypeOf(value)[0] === "object") {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in record)) errors.push(`${path}.${key}: requerido`);
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in record) validate(record[key], child as Schema, `${path}.${key}`, errors);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in (schema.properties ?? {}))) errors.push(`${path}.${key}: propiedad no permitida`);
      }
    }
  }
}

function roundTrip<T extends object>(doc: T): Record<string, unknown> {
  return BSON.deserialize(BSON.serialize({ _id: new BSON.ObjectId(), ...doc }), { promoteValues: false }) as Record<string, unknown>;
}

function check(schemas: Record<string, Schema>, name: string, doc: object): string[] {
  const errors: string[] = [];
  const { _id, ...rest } = roundTrip(doc);
  void _id;
  validate(rest, schemas[name] as Schema, name, errors);
  return errors;
}

const W = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const J = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";

let schemas: Record<string, Schema> = {};

beforeAll(async () => {
  const names = [
    "20261210200000-create-media-analysis.js",
    "20261210200100-create-story-plans.js",
    "20261210200200-create-render-manifests.js",
    "20261210200300-create-agent-runs.js",
  ];
  for (const file of names) {
    const migration = require(`../mongo/migrations/${file}`);
    const fakeDb = {
      listCollections: () => ({ toArray: async () => [] }),
      createCollection: async (name: string, options: { validator: { $jsonSchema: Schema } }) => {
        schemas[name] = options.validator.$jsonSchema;
      },
      collection: () => ({ createIndex: async () => "ok" }),
    };
    await migration.up(fakeDb);
  }
});

describe("mongo documents written by the backend", () => {
  it("accepts a media analysis document", () => {
    const now = new Date();
    const doc = {
      workspaceId: W,
      mediaId: M1,
      jobId: J,
      version: 1,
      kind: "photo",
      description: "Dos personas en la playa",
      transcript: "hola",
      capturedAt: resolveCapturedAt({ captured_at: "2026-01-01T10:00:00Z" }, null),
      quality: { sharpness: 0.8, exposure: 1, issues: ["borrosa"] },
      duplicateOfMediaId: null,
      contentHash: "a".repeat(64),
      tags: ["playa"],
      uncertainFields: ["lugar"],
      model: { provider: "google", name: "gemini-3.5-flash" },
      promptVersion: "curator-v1",
      createdAt: now,
      expiresAt: now,
    };
    expect(check(schemas, "media_analysis", doc)).toEqual([]);
    expect(check(schemas, "media_analysis", { ...doc, capturedAt: { value: null, source: "unknown" }, duplicateOfMediaId: M2 })).toEqual([]);
  });

  it("accepts a story plan built from agent outputs", () => {
    const moments = toPlanMoments({
      title: "Verano",
      moments: [
        { id: "m1", title: "Playa", mediaIds: [M1], narration: "Un dia de sol", startsAt: "2026-01-01T10:00:00Z", sources: [M1], uncertainFields: [] },
        { id: "m2", title: "Cena", mediaIds: [M2], narration: "Cena", startsAt: null, sources: [], uncertainFields: ["lugar"] },
      ],
    });
    const design = normalizeDesign(null, moments, "vertical", 60);
    const now = new Date();
    const doc = {
      workspaceId: W,
      jobId: J,
      version: 1,
      status: "approved",
      tone: "warm",
      title: "Verano",
      moments,
      design,
      approval: { by: W, at: now },
      createdAt: now,
      updatedAt: now,
    };
    expect(check(schemas, "story_plans", doc)).toEqual([]);
  });

  it("accepts a render manifest and its updates", () => {
    const moments = toPlanMoments({
      title: "t",
      moments: [{ id: "m1", title: "a", mediaIds: [M1], narration: "n", startsAt: null, sources: [], uncertainFields: [] }],
    });
    const design = normalizeDesign(null, moments, "vertical", 60);
    const { edit } = buildEdit(moments, design, () => ({ kind: "photo", src: "r2://k" }));
    const now = new Date();
    const doc = {
      workspaceId: W,
      jobId: J,
      planVersion: 1,
      version: 1,
      provider: "shotstack",
      timeline: edit.timeline,
      output: { format: "mp4", orientation: "vertical", resolution: "hd", maxDurationSeconds: 60 },
      render: { status: "done", providerRenderId: "abc", progress: 100, url: "https://x/y.mp4", error: null, finishedAt: now },
      createdAt: now,
      updatedAt: now,
    };
    expect(check(schemas, "render_manifests", doc)).toEqual([]);
    expect(check(schemas, "render_manifests", { ...doc, render: { status: "queued", providerRenderId: null, progress: 0, url: null, error: null, finishedAt: null } })).toEqual([]);
  });

  it("accepts agent run documents produced by runAgent", async () => {
    vi.resetModules();
    const stored: Record<string, any> = {};
    vi.doMock("../src/db/repositories.js", () => ({
      agentRuns: {
        start: async (doc: object) => {
          Object.assign(stored, doc);
          return "id";
        },
        finish: async (_id: string, patch: object) => {
          Object.assign(stored, patch);
        },
      },
    }));
    vi.doMock("../src/orchestrator/queue.js", () => ({ emitEvent: async () => undefined }));
    const { runAgent } = await import("../src/orchestrator/run-agent.js");
    const ctx = { job: { id: J }, workspace: { id: W } } as never;

    await runAgent(
      ctx,
      { agent: "narrator", model: { provider: "google", name: "m" }, promptVersion: "v1", startMessage: "s" },
      async () => ({
        value: 1,
        inputRefs: [M1, M2],
        output: { moments: 2 },
        tokens: { input: 1200, output: 340 },
        validation: { passed: true, errors: [] },
        doneMessage: "ok",
      }),
    );
    expect(check(schemas, "agent_runs", stored)).toEqual([]);
    expect(stored.status).toBe("succeeded");

    const failed: Record<string, any> = {};
    vi.doMock("../src/db/repositories.js", () => ({
      agentRuns: {
        start: async (doc: object) => {
          Object.assign(failed, doc);
          return "id";
        },
        finish: async (_id: string, patch: object) => {
          Object.assign(failed, patch);
        },
      },
    }));
    vi.resetModules();
    const again = await import("../src/orchestrator/run-agent.js");
    await expect(
      again.runAgent(
        ctx,
        { agent: "reviewer", model: { provider: "internal", name: "rules" }, promptVersion: "v1", startMessage: "s" },
        async () => {
          throw new Error("x".repeat(5000));
        },
      ),
    ).rejects.toThrow();
    expect(check(schemas, "agent_runs", failed)).toEqual([]);
    expect(failed.status).toBe("failed");
  });

  it("detects documents that violate the validators", () => {
    expect(check(schemas, "story_plans", { workspaceId: "no-uuid" }).length).toBeGreaterThan(0);
    expect(
      check(schemas, "agent_runs", {
        workspaceId: W,
        jobId: J,
        agent: "curator",
        status: "started",
        model: { provider: "p", name: "n" },
        promptVersion: "v",
        startedAt: new Date(),
        durationMs: 1.5,
        expiresAt: new Date(),
      }).length,
    ).toBeGreaterThan(0);
  });
});
