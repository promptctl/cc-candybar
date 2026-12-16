// Writes the worker tier's weights (test/shard-weights.generated.json) from the
// records CI keeps: each file's least passed time over the runs given
// (scripts/lib/shard-weights.cjs `weigh`). Give it several runs, and runs of
// main: one run's shards sit on runners of different speeds, and a branch's
// test may not be main's.
//
//   gh run download <run> -n test-records -D <dir>/<run>    # each run into a new directory
//   node scripts/test-weights.mjs <dir>/<run>...

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { selectedFiles } from "./lib/selected-files.mjs";

const require = createRequire(import.meta.url);
const { WEIGHTS_FILE, parseWeights, serializeWeights, weigh } = require("./lib/shard-weights.cjs");
const { parseRecords } = require("./lib/test-records.cjs");

// The run the workflow shards, so the one whose files are dealt by weight.
const RUN = "worker";

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  throw new Error("usage: test-weights.mjs <a run's downloaded test-records directory>...");
}

// [LAW:no-silent-failure] A directory without the run's records throws here,
// naming the file it lacks.
const records = dirs.flatMap((dir) => parseRecords(readFileSync(path.join(dir, `${RUN}.jsonl`), "utf8")));
const files = await selectedFiles(RUN);
const table = serializeWeights(weigh(records, files));
// Read back through the deal's own parse before it is written, so a table the
// sequencer would refuse is refused here and not in a CI job.
const weights = parseWeights(table);
writeFileSync(WEIGHTS_FILE, table);

console.log(`${weights.size} of the ${RUN} run's ${files.length} files weighed from ${dirs.length} runs`);
for (const file of files.filter((file) => !weights.has(file)).sort()) {
  console.log(`no passed record of ${file}`);
}
