// The run outside the process tier, which needs no build. The pattern is config
// and not `--testPathIgnorePatterns`, whose array form swallows a positional
// path and runs everything but the file asked for.

import base, { TEST_MATCH, reportersFor } from "./jest.config.js";
import { PROCESS_TIER_DIR, UNIT_DIRS, ignoring } from "./test/helpers/tiers.cjs";

export default {
  ...base,
  // Recycle workers after idle memory exceeds 512MB so long-lived Node 24
  // workers running ~80 ESM VM-context suites do not trip V8's MarkCompact GC
  // crash (`ClearStaleLeftTrimmedPointerVisitor`).
  workerIdleMemoryLimit: "512MB",
  testMatch: TEST_MATCH,
  reporters: reportersFor("worker"),
  testPathIgnorePatterns: [PROCESS_TIER_DIR, ...UNIT_DIRS].map(ignoring),
};
