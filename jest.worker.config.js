// The run outside the process tier, which needs no build. The pattern is config
// and not `--testPathIgnorePatterns`, whose array form swallows a positional
// path and runs everything but the file asked for.

import base, { TEST_MATCH, reportersFor } from "./jest.config.js";
import { PROCESS_TIER_DIR, UNIT_DIRS, ignoring } from "./test/helpers/tiers.cjs";

export default {
  ...base,
  // [LAW:no-mode-explosion] Temporary Jest worker recycling cap (owner:
  // Brandon; exit plan: remove once local Node upgrades past the Node 24 V8
  // `ClearStaleLeftTrimmedPointerVisitor` MarkCompact GC crash on long-lived
  // ESM VM-context workers).
  workerIdleMemoryLimit: "512MB",
  testMatch: TEST_MATCH,
  reporters: reportersFor("worker"),
  testPathIgnorePatterns: [PROCESS_TIER_DIR, ...UNIT_DIRS].map(ignoring),
};
