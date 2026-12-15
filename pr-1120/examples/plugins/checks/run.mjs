// Run this from the project directory. The status file lives beside the plugin.
import { spawnSync } from "node:child_process";
import { renameSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error("Usage: node run.mjs <command> [args...]");
const output = new URL("./checks.json", import.meta.url);
const temporary = new URL("./checks." + process.pid + ".tmp", import.meta.url);
function publish(result) {
  const project = basename(process.cwd());
  writeFileSync(temporary, JSON.stringify({ project, ...result }) + "\n");
  renameSync(temporary, output);
}

publish({ state: "running" });
const start = performance.now();
const child = spawnSync(command, args, { stdio: "inherit" });
const seconds = Math.round((performance.now() - start) / 1000);
const code = child.status ?? 1;
publish({ state: code === 0 ? "passed" : "failed", code, seconds });
if (child.error) throw child.error;
if (child.signal) process.kill(process.pid, child.signal);
process.exitCode = code;
