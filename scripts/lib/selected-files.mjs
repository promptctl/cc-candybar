// [LAW:one-source-of-truth] The files a run selects are the ones Jest's own
// search finds under that run's config, the search every job of the run starts
// from. So a tool outside Jest asks Jest to list them, and holds no glob of its
// own to drift from the configs.
//
// A run is named for its config: jest.<run>.config.js reports as <run>
// (jest.config.js `reportersFor`). A config that reports under another name
// reads here as a run with no record of any of its files.

import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const { REPO } = require("./repo.cjs");
const { fileOf } = require("./test-records.cjs");

/**
 * @param {string} run
 * @returns {Promise<string[]>} the run's test files, relative to the repository root
 */
export async function selectedFiles(run) {
  // Jest as a program: its packages belong to the suite (import-zones.mjs),
  // and listing runs no test and no setup.
  const { stdout } = await promisify(execFile)(
    path.join(REPO, "node_modules", ".bin", "jest"),
    ["--config", `jest.${run}.config.js`, "--listTests", "--json"],
    { cwd: REPO },
  );
  return /** @type {string[]} */ (JSON.parse(stdout)).map((file) => fileOf(REPO, file));
}
