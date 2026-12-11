// Candybar stages this entry beside cc-extra's src directory. The upstream
// hosted and inspected launchers retain their own separate entry points.
import { createRequire } from "node:module";
import { CHILD_BUN_ENV, type BunChildStartup } from "./attach-launcher.js";

const staged = createRequire(__filename);

// The picker's read-only preflight uses the same vendored statusline adapter
// as launch. Run this on its own so the host never retains the module graph.
function checkSupport(binary: string): number {
  const { readGraphFromFile } = staged("./src/bun-graph.js");
  const { resolveBreakpoints } = staged("./src/seam-plan.js");
  const { SEAMS } = staged("./src/seams.js");
  const graph = readGraphFromFile(binary);
  if (!graph.ok) return 1;
  const modules = new Map(
    graph.modules.map((m: { name: string }) => [m.name, m]),
  );
  if (!resolveBreakpoints(modules, SEAMS).ok) return 1;
  process.stdout.write("supported\n");
  return 0;
}

async function main(): Promise<number> {
  const [binary, ...args] = process.argv.slice(2);
  const startup = process.env[CHILD_BUN_ENV];
  if (startup === undefined && binary === "--check" && args.length === 1)
    return checkSupport(args[0]!);
  if (!binary || startup === undefined)
    throw new Error(
      "start the Bun supervisor through Candybar's attach preload",
    );
  delete process.env[CHILD_BUN_ENV];
  const { cwd, env } = JSON.parse(startup) as BunChildStartup;
  process.chdir(cwd);
  Object.assign(process.env, env);
  const { attachAndRun } = staged("./src/bun-attach.js") as {
    attachAndRun(binary: string, args: string[]): Promise<number>;
  };
  return attachAndRun(binary, args);
}

main().then(
  (status) => {
    process.exitCode = status;
  },
  (error: Error) => {
    process.stderr.write(`cc-candybar: Bun supervisor: ${error.message}\n`);
    process.exitCode = 1;
  },
);
