// Run from the project directory. The status file lives beside the plugin.
import { spawn } from "node:child_process";
import { once } from "node:events";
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
const child = spawn(command, args, { stdio: "inherit" });
const interrupt = () => child.kill("SIGINT");
const terminate = () => child.kill("SIGTERM");
process.on("SIGINT", interrupt);
process.on("SIGTERM", terminate);

async function result() {
  try {
    return await once(child, "exit");
  } catch (error) {
    const reason = error instanceof Error && "code" in error ? error.code : String(error);
    publish({ state: "error", reason });
    throw error;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

// Publish the child's actual outcome before propagating it to the caller.
const [code, signal] = await result();
const seconds = Math.round((performance.now() - start) / 1000);
if (signal) {
  publish({ state: "stopped", signal, seconds });
  process.kill(process.pid, signal);
} else {
  publish({ state: code === 0 ? "passed" : "failed", code, seconds });
  process.exitCode = code;
}
