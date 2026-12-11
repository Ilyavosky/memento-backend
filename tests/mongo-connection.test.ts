import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ ctor: vi.fn(), connect: vi.fn(), close: vi.fn(), db: vi.fn() }));
vi.mock("mongodb", () => ({ MongoClient: mock.ctor }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  mock.connect.mockResolvedValue(undefined);
  mock.close.mockResolvedValue(undefined);
  mock.db.mockReturnValue({ collection: vi.fn() });
  mock.ctor.mockImplementation(function () { return { connect: mock.connect, close: mock.close, db: mock.db }; });
});
afterEach(() => vi.useRealTimers());

describe("Mongo connection recovery", () => {
  it("shares one connection for simultaneous requests", async () => {
    const { getDb } = await import("../src/db/mongo.js");
    const [first, second] = await Promise.all([getDb(), getDb()]);
    expect(first).toBe(second);
    expect(mock.connect).toHaveBeenCalledTimes(1);
    expect(mock.ctor).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 8_000 }));
  });

  it("bounds a stalled DNS/connection attempt and disposes the client", async () => {
    mock.connect.mockReturnValue(new Promise(() => undefined));
    const { getDb } = await import("../src/db/mongo.js");
    const rejected = expect(getDb()).rejects.toThrow("base de análisis (MongoDB)");
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(mock.close).toHaveBeenCalledTimes(1);
  });

  it("allows another connection after a TLS failure", async () => {
    mock.connect.mockRejectedValueOnce(new Error("TLS alert 80"));
    const { getDb } = await import("../src/db/mongo.js");
    await expect(getDb()).rejects.toThrow("Comprueba la conexión de Atlas");
    await expect(getDb()).resolves.toBeDefined();
    expect(mock.ctor).toHaveBeenCalledTimes(2);
    expect(mock.close).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a connection that resolves after its timeout", async () => {
    let lateConnect!: () => void;
    mock.connect.mockReturnValueOnce(new Promise<void>((resolve) => { lateConnect = resolve; }));
    const { getDb } = await import("../src/db/mongo.js");
    const rejected = expect(getDb()).rejects.toThrow("MongoDB");
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    lateConnect();
    await Promise.resolve();
    await getDb();
    expect(mock.ctor).toHaveBeenCalledTimes(2);
  });
});
