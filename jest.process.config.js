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
  // [LAW:no-ambient-temporal-coupling] This config sets the tier's
  // concurrency. Measured on CI: with one worker per core, every file ran 3-7x
  // slower than locally and fixed test budgets ran out. Inferred: each worker
  // keeps about two cores busy (itself plus the daemon, renderer or browser it
  // drives), so it gets one worker per two cores, under the shared cap.
  maxWorkers: Math.max(
    1,
    Math.min(base.maxWorkers, Math.floor(os.availableParallelism() / 2)),
  ),
};
