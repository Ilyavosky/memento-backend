import { env } from "./config/env.js";
import { closeDb } from "./db/mongo.js";
import { startWorker } from "./orchestrator/worker.js";

const worker = startWorker(env.WORKER_ID);
console.log(`Worker ${env.WORKER_ID} en marcha`);

async function shutdown() {
  await worker.stop();
  await closeDb();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
