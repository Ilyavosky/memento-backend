import { MongoClient, type Db } from "mongodb";
import { env } from "../config/env.js";
import { HttpError } from "../lib/http-error.js";

let client: MongoClient | null = null;
let connecting: Promise<Db> | null = null;
const CONNECTION_TIMEOUT_MS = 15_000;

export async function getDb(): Promise<Db> {
  if (client) return client.db(env.MONGODB_DB);
  if (!connecting) {
    const next = new MongoClient(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10_000,
      connectTimeoutMS: 8_000,
      ignoreUndefined: true,
    });
    connecting = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Server selection alone does not bound a stalled SRV DNS lookup.
        await Promise.race([
          next.connect(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("MongoDB connection timeout")), CONNECTION_TIMEOUT_MS);
          }),
        ]);
        client = next;
        return next.db(env.MONGODB_DB);
      } catch (err) {
        connecting = null;
        void next.close().catch(() => undefined);
        console.error("mongodb connection failed", err instanceof Error ? err.message : err);
        throw new HttpError(
          503,
          "mongo_unavailable",
          "No se pudo conectar con la base de análisis (MongoDB). Comprueba la conexión de Atlas y las IPs permitidas, y vuelve a intentarlo.",
        );
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
  }
  return connecting;
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    connecting = null;
  }
}
