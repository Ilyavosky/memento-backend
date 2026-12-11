import { config } from "dotenv";
import { Resolver } from "node:dns/promises";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";

// Use the same file as the migration commands, without printing its contents.
config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

function report(stage, result, details = {}) {
  console.log(JSON.stringify({ stage, result, ...details }));
}

function errorCode(error) {
  return String(error?.code ?? error?.cause?.code ?? error?.name ?? "unknown");
}

function probeTls(node, index, tls12Only) {
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: node.name,
      port: node.port,
      servername: node.name,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      ...(tls12Only ? { maxVersion: "TLSv1.2" } : {}),
    });
    let settled = false;
    const finish = (result, details = {}) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      report("tls", result, { node: index + 1, mode: tls12Only ? "TLSv1.2" : "default", ...details });
      resolve(result === "ok");
    };
    socket.setTimeout(5000, () => finish("failed", { code: "TIMEOUT" }));
    socket.once("secureConnect", () => finish("ok", { protocol: socket.getProtocol() }));
    socket.once("error", (error) => finish("failed", { code: errorCode(error) }));
  });
}

async function diagnose() {
  report("runtime", "ok", { node: process.version });
  const raw = process.env.MONGODB_URI;
  if (!raw) {
    report("configuration", "failed", { code: "MONGODB_URI_MISSING" });
    return false;
  }
  let uri;
  try {
    uri = new URL(raw);
    if (uri.protocol !== "mongodb+srv:") throw new Error("unsupported");
  } catch {
    report("configuration", "failed", { code: "EXPECTED_ATLAS_SRV_URI" });
    return false;
  }
  if (["tlsInsecure", "tlsAllowInvalidCertificates", "tlsAllowInvalidHostnames"].some((key) => uri.searchParams.get(key) === "true") || uri.searchParams.get("tls") === "false") {
    report("configuration", "failed", { code: "TLS_VALIDATION_DISABLED" });
    return false;
  }
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  let nodes;
  try {
    nodes = await resolver.resolveSrv(`_mongodb._tcp.${uri.hostname}`);
    if (!nodes.length) throw new Error("empty");
    report("dns", "ok", { nodes: nodes.length });
  } catch (error) {
    report("dns", "failed", { code: errorCode(error) });
    return false;
  }
  const tlsResults = await Promise.all(nodes.slice(0, 3).flatMap((node, index) => [probeTls(node, index, false), probeTls(node, index, true)]));
  if (!tlsResults.some(Boolean)) return false;

  const client = new MongoClient(raw, { serverSelectionTimeoutMS: 8000, connectTimeoutMS: 5000, maxPoolSize: 1 });
  try {
    await client.connect();
    await client.db(process.env.MONGODB_DB || "recuerdos").command({ ping: 1 }, { timeoutMS: 5000 });
    report("mongo_ping", "ok");
    return true;
  } catch (error) {
    report("mongo_ping", "failed", { code: errorCode(error) });
    return false;
  } finally {
    await client.close();
  }
}

// Bound total execution even if the OS resolver stalls during driver discovery.
const deadline = setTimeout(() => {
  report("diagnostic", "failed", { code: "TOTAL_TIMEOUT" });
  process.exit(1);
}, 30000);

try {
  process.exitCode = await diagnose() ? 0 : 1;
} catch (error) {
  report("diagnostic", "failed", { code: errorCode(error) });
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
}
