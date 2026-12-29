import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { argv } from "node:process";
import { URL } from "node:url";
import { record } from "./record.mjs";

const output = argv[2];
if (!output || argv.length !== 3) {
  throw new Error(
    "Usage: node docs/design/probes/split-star/build.mjs <output.html>",
  );
}

// [LAW:one-source-of-truth] Run the fork pinned by the workspace and label the recording with the installed version.
const motion = new URL("../../../../packages/motion-v2/", import.meta.url);
const fork = new URL("node_modules/@promptctl/rapier2d-compat/", motion);
const manifest = async (dir) =>
  JSON.parse(await readFile(new URL("package.json", dir), "utf8"));
const installed = await manifest(fork);
assert.equal(
  installed.version,
  (await manifest(motion)).devDependencies[installed.name],
);
const { default: R } = await import(
  new URL(installed.exports["."].import, fork)
);
await R.init();

const traces = [0.01, 0.005].map((dt) => record(R, dt));
const template = await readFile(
  new URL("replay.html", import.meta.url),
  "utf8",
);
const html = template
  .replace("FORK_VERSION", installed.version)
  .replace("RECORDED_TRACES", JSON.stringify(traces));
await mkdir(dirname(output), { recursive: true });
await writeFile(output, html);
