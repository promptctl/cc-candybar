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
  // [LAW:single-enforcer] The tier's files are dealt to CI's shards, and started
  // in a job, by this sequencer over the committed table of their recorded
  // times. Jest's own deal is by a hash of the path, and its own start by file
  // size.
  testSequencer: "<rootDir>/test/weighted-sequencer.cjs",
  reporters: reportersFor("worker"),
  testPathIgnorePatterns: [PROCESS_TIER_DIR, ...UNIT_DIRS].map(ignoring),
};
