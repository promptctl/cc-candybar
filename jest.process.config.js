// The process tier alone, the half of the suite that needs a build. With
// `pnpm test:unit` and `pnpm test:worker` it is all of `pnpm test`, and CI runs
// the three around its build step.

import os from "node:os";
import base, { TEST_MATCH, reportersFor } from "./jest.config.js";
import { PROCESS_TIER_DIR } from "./test/helpers/tiers.cjs";

export default {
  ...base,
  testMatch: TEST_MATCH,
  reporters: reportersFor("process"),
  roots: [`<rootDir>/${PROCESS_TIER_DIR}`],
  // A process-tier file is never one busy
  // process: its worker drives a real daemon, the renderers that daemon
  // launches, a cold start of the bundle for every CLI call, and sometimes a
  // headless Chrome, mostly in sequence. A worker per core therefore asks for
  // at least twice the cores there are, and every test's fixed budget then
  // pays for its neighbours' cold starts. Half the cores leaves each worker
  // the core its children run on.
  // The shared cap still bounds a machine with more cores.
  maxWorkers: Math.max(
    1,
    Math.min(base.maxWorkers, Math.floor(os.availableParallelism() / 2)),
  ),
};
