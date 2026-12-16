// Run once from a deployment step or scheduler. An unavailable endpoint
// reports status 0. Exit nonzero on a network failure or non-2xx response.
import { renameSync, writeFileSync } from "node:fs";

const [env, address] = process.argv.slice(2);
if (!env || !address) throw new Error("Usage: node probe.mjs <environment> <url>");
const url = new URL(address);
const start = performance.now();
let status = 0;
let release = "";
let ms;
try {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "manual" });
  ms = Math.round(performance.now() - start);
  status = response.status;
  release = response.headers.get("x-release-id") ?? "";
  await response.body?.cancel();
} catch (error) {
  ms ??= Math.round(performance.now() - start);
  console.error(error);
}
const output = new URL("./health.json", import.meta.url);
const temporary = new URL("./health." + process.pid + ".tmp", import.meta.url);
writeFileSync(temporary, JSON.stringify({ env, status, ms, release }) + "\n");
renameSync(temporary, output);
process.exitCode = status >= 200 && status < 300 ? 0 : 1;
