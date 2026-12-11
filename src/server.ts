import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { startWorker } from "./orchestrator/worker.js";

createApp().listen(env.PORT, () => {
  console.log(`API escuchando en el puerto ${env.PORT}`);
});

if (env.WORKER_IN_PROCESS) {
  startWorker(env.WORKER_ID);
  console.log(`Worker ${env.WORKER_ID} en marcha dentro del proceso de la API`);
}
