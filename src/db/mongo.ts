import { MongoClient, type Db } from "mongodb";
import { env } from "../config/env.js";

let client: MongoClient | null = null;
let connecting: Promise<Db> | null = null;

export async function getDb(): Promise<Db> {
  if (client) return client.db(env.MONGODB_DB);
  if (!connecting) {
    const next = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, ignoreUndefined: true });
    connecting = next
      .connect()
      .then(() => {
        client = next;
        return next.db(env.MONGODB_DB);
      })
      .catch((err) => {
        connecting = null;
        throw err;
      });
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
