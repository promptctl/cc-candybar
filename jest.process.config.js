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
  // [LAW:one-source-of-truth] This config alone sets the tier's worker count,
  // under the shared cap. Each worker keeps about two cores busy (itself plus
  // the daemon, renderers, CLI cold starts or browser it drives), so the tier
  // runs one worker per two cores. This is the limit that binds: the daemon
  // pool counts daemons only, and its slots outnumber these workers, so it
  // never limits the CPU work around them.
  maxWorkers: Math.max(
    1,
    Math.min(base.maxWorkers, Math.floor(os.availableParallelism() / 2)),
  ),
};
