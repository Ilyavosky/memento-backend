import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobContext } from "../src/orchestrator/context.js";

const mock = vi.hoisted(() => ({ start: vi.fn(), finish: vi.fn(), event: vi.fn() }));
vi.mock("../src/db/repositories.js", () => ({ agentRuns: { start: mock.start, finish: mock.finish } }));
vi.mock("../src/orchestrator/queue.js", () => ({ emitEvent: mock.event }));
import { runAgent } from "../src/orchestrator/run-agent.js";

const ctx = { job: { id: "job" }, workspace: { id: "space" } } as JobContext;
const spec = { agent: "curator" as const, model: { provider: "google", name: "test" }, promptVersion: "test", startMessage: "Revisando recuerdos" };

beforeEach(() => {
  vi.clearAllMocks();
  mock.finish.mockResolvedValue(undefined);
  mock.event.mockResolvedValue(undefined);
});

describe("agent startup failures", () => {
  it("emits the start and failure even when Mongo cannot store the agent run", async () => {
    const failure = new Error("No se pudo conectar con MongoDB");
    mock.start.mockRejectedValueOnce(failure);
    const fn = vi.fn();
    await expect(runAgent(ctx, spec, fn)).rejects.toBe(failure);
    expect(mock.event).toHaveBeenNthCalledWith(1, "job", "space", "curator", "started", spec.startMessage);
    expect(mock.event).toHaveBeenNthCalledWith(2, "job", "space", "curator", "failed", failure.message);
    expect(mock.event.mock.invocationCallOrder[0]).toBeLessThan(mock.start.mock.invocationCallOrder[0]!);
    expect(fn).not.toHaveBeenCalled();
    expect(mock.finish).not.toHaveBeenCalled();
  });
});
