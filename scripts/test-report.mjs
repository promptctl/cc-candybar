// Prints the layer report over a run's records (test-records/<run>.jsonl): count
// and time per layer, the pre-merge wall time, and every file that did not pass.
// In CI it also lands in the job summary. The records are the only input, so a
// number here is one a record holds. It is given the runs it is a report of,
// because a run that left no records has to fail the report and not read as quiet.
//
// It fails, too, on a file a run's config selects that the run did not run
// once, naming each: one the run's records hold no record of, or more than
// one, or only a record that it never ran. A file no job ran is a test that
// stopped running in a run that reads green.
//
// Last it prints the run the weights are of by shard, each shard's time beside
// the weight its files were dealt by and how slow its runner was, then that
// run's slowest files and the files the table of weights does not hold. That
// part judges nothing and fails nothing: it is where a shard or a file growing
// toward its job's limit is seen, and where a reader decides to generate the
// table again, split a file or add a shard.
//
//   node scripts/test-report.mjs --runs worker,process

import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

import { selectedFiles } from "./lib/selected-files.mjs";

const require = createRequire(import.meta.url);
const { WEIGHED_RUN, WEIGHTS_FILE, parseWeights, weigher } = require("./lib/shard-weights.cjs");
const {
  byShard,
  missingRuns,
  notRunOnce,
  parseRecords,
  renderByShard,
  renderNotRunOnce,
  renderSummary,
  summarise,
  unweighed,
  wholeRecords,
} = require("./lib/test-records.cjs");

const runsAt = process.argv.indexOf("--runs");
const runs = runsAt === -1 ? [] : (process.argv[runsAt + 1] ?? "").split(",").filter(Boolean);
if (runs.length === 0) throw new Error("--runs needs the runs to report, such as --runs worker,process");

const dir = path.resolve(import.meta.dirname, "..", "test-records");
// [LAW:no-silent-failure] A missing file throws here, naming the run, and so
// does a file an older commit's reporter wrote, naming the file: every view
// below reads the whole record this commit's reporter writes.
const records = runs.flatMap((run) => {
  const file = path.join(dir, `${run}.jsonl`);
  return wholeRecords(parseRecords(readFileSync(file, "utf8")), file);
});
const missing = missingRuns(records, runs);
if (missing.length > 0) throw new Error(`no records for ${missing.join(", ")}`);

const selected = await Promise.all(runs.map(async (run) => ({ run, files: await selectedFiles(run) })));
const notOnce = notRunOnce(selected, records);

// [LAW:one-source-of-truth] The weights are the committed table's and a file
// it does not hold weighs what the deal weighs it. A shard's weight here is
// the weight of the files of it that Jest timed, which is the weight its
// job's log says it was dealt where Jest timed every one.
const weights = parseWeights(readFileSync(WEIGHTS_FILE, "utf8"));
const weighed = records.filter((record) => record.run === WEIGHED_RUN);

const report = [
  renderSummary(summarise(records)),
  ...renderNotRunOnce(notOnce),
  ...renderByShard(WEIGHED_RUN, byShard(weighed, weigher(weights)), unweighed(weighed, weights)),
].join("\n");
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Tests by layer\n\n${report}\n`);
}
// [LAW:no-silent-failure] After the report is written, so a run that lost a
// file still shows everything its records hold.
if (notOnce.length > 0) {
  throw new Error(
    `${notOnce.length} selected files have no record, more than one, or one of a file that never ran; ` +
      "the report above names each",
  );
}
