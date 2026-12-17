// [LAW:one-source-of-truth] The record of a test file, and every view over it.
// A CI run keeps one record per file; the layer report, and later the flake rate
// and the budget checks, read the records and keep no number of their own.
// CommonJS because the reporter and the report script load it untransformed.

const path = require("node:path");

// A file's layer is the first directory under test/ that holds it, and `root`
// for a file directly in test/, which makes a misplaced suite visible in a partial run.
// The names are not listed here: which directories are layers is the plan's to
// say, and a directory nobody named shows in the report as a layer of its own
// rather than reading as root.
const ROOT_LAYER = "root";

// [LAW:one-source-of-truth] exception: jest builds this failure for a file with
// no test (@jest/core's TestScheduler) and exports nothing to compare against.
// A file that fails to load arrives in the same shape, and the message is the
// only difference. On a jest upgrade, compare it with the scheduler's.
const NO_TEST_MESSAGE = "Your test suite must contain at least one test.";

// A run that is not sharded is one job, which runs every file of the run.
const WHOLE_RUN = Object.freeze({ index: 1, count: 1 });

/**
 * @typedef {"passed" | "failed" | "errored" | "empty" | "skipped"} RanOutcome
 * @typedef {{ name: string, outcome: string, durationMs: number }} CaseRecord
 * The job of its run that was handed a file: job `index` of `count`, from 1.
 * @typedef {{ index: number, count: number }} Shard
 * A file that ran. `startedAt` and `endedAt` are epoch milliseconds, so a run's
 * wall time is read off its records. They are null for a file whose result jest
 * built itself (no test, failed to load), which carries zeros there.
 * @typedef {{
 *   file: string, layer: string, run: string, shard: Shard, count: number, durationMs: number,
 *   startedAt: number | null, endedAt: number | null, outcome: RanOutcome, cases: CaseRecord[],
 * }} RanRecord
 * A file the run selected and produced no result for. It has no count and no
 * time, because a zero there would be summed into its layer as a measurement.
 * @typedef {{ file: string, layer: string, run: string, shard: Shard, outcome: "never-ran" }} NeverRanRecord
 * A record as this commit's reporter writes it.
 * @typedef {RanRecord | NeverRanRecord} FileRecord
 * [LAW:types-are-the-program] A record as a records file of any commit holds
 * it: the fields every reporter has written. A records file outlives the
 * commit whose reporter wrote it, and the weights are generated from other
 * commits' runs, so this is all the parse says of a record. A reader that
 * needs the whole record asks for it at its read of the file (`wholeRecords`).
 * @typedef {Pick<RanRecord, "file" | "outcome" | "durationMs"> | Pick<NeverRanRecord, "file" | "outcome">} ParsedRecord
 */

/**
 * [LAW:dataflow-not-control-flow] The shard a job is, from what Jest's config
 * holds of it (`globalConfig.shard`), which is nothing for a run that is not
 * sharded. That run is shard 1 of 1, so every record names a shard, every run
 * is a list of shards, and no view over the records asks whether one is there.
 * @param {{ shardIndex: number, shardCount: number } | undefined} shard
 * @returns {Shard}
 */
function shardOf(shard) {
  return shard === undefined ? WHOLE_RUN : { index: shard.shardIndex, count: shard.shardCount };
}

/**
 * [LAW:one-source-of-truth] A test file's name: its path from the root, as the
 * platform writes it. A record carries it, the worker tier's weights are keyed
 * by it and looked up by it, and a run's selection is held to its records by
 * it. A second rule that disagreed with this one would fail nothing: every file
 * would read as unweighed and the deal would go by count.
 * @param {string} rootDir
 * @param {string} testPath the file's absolute path
 * @returns {string}
 */
function fileOf(rootDir, testPath) {
  return path.relative(rootDir, testPath);
}

/** @param {string} file path relative to the repository root @returns {string} */
function layerOf(file) {
  const [root, layer, child] = file.split(path.sep);
  return root === "test" && child !== undefined ? (layer ?? ROOT_LAYER) : ROOT_LAYER;
}

/**
 * `empty` is a file that loaded and held no case; `errored` is one that did not
 * run (it failed to load, or a hook threw); `failed` ran and some case did not
 * pass.
 * @param {{ testExecError?: { message?: string }, numFailingTests: number, numPassingTests: number }} result
 * @returns {RanOutcome}
 */
function outcomeOf(result) {
  if (result.testExecError) {
    return result.testExecError.message === NO_TEST_MESSAGE ? "empty" : "errored";
  }
  if (result.numFailingTests > 0) return "failed";
  if (result.numPassingTests > 0) return "passed";
  return "skipped";
}

/**
 * [LAW:nothing-unseen] A skipped case can still carry a failing beforeAll.
 * Record the failure Jest attributed to it.
 * @param {{ ancestorTitles: string[], title: string, status: string, failureMessages: string[], duration?: number | null }} test
 * @returns {CaseRecord}
 */
function caseRecord(test) {
  return {
    name: [...test.ancestorTitles, test.title].join(" › "),
    outcome: test.failureMessages.length > 0 ? "failed" : test.status,
    durationMs: test.duration ?? 0,
  };
}

/**
 * A file's outcome is derived from its cases, so the two fields cannot disagree
 * and a file with a failed case reads failed, however the gate treated it. The
 * gate's verdict is jest's exit code and no field of a record.
 * @param {{ testFilePath: string, testResults: Array<{ ancestorTitles: string[], title: string, status: string, failureMessages: string[], duration?: number | null }>, perfStats: { runtime: number, start: number, end: number }, testExecError?: { message?: string }, numFailingTests: number, numPassingTests: number }} result
 * @param {string} rootDir
 * @param {string} run
 * @param {Shard} shard the job that ran the file
 * @returns {RanRecord}
 */
function recordOf(result, rootDir, run, shard) {
  const file = fileOf(rootDir, result.testFilePath);
  const cases = result.testResults.map(caseRecord);
  // Jest counts a failing test by its status, so a skipped case with a failing hook
  // contributes the failure recorded on the case.
  const uncounted = result.testResults.filter((t) => t.status !== "failed" && t.failureMessages.length > 0).length;
  return {
    file,
    layer: layerOf(file),
    run,
    shard,
    count: cases.length,
    durationMs: result.perfStats.runtime,
    startedAt: result.perfStats.start || null,
    endedAt: result.perfStats.end || null,
    outcome: outcomeOf({ ...result, numFailingTests: result.numFailingTests + uncounted }),
    cases,
  };
}

// [LAW:one-source-of-truth] A records file is one record a line, each line
// ended by a newline, and the two functions below are all that knows it: a
// job's reporter writes its file with the first and every reader reads with
// the second. The gate joins a run by setting its jobs' files one after
// another (.github/workflows/release.yml), which reads as every job's records
// because no line is left open at a file's end.

/**
 * @param {readonly FileRecord[]} records
 * @returns {string}
 */
function serializeRecords(records) {
  return records.map((record) => JSON.stringify(record)).join("\n") + "\n";
}

/**
 * An empty line is no record. The piece after the last newline is one, and so
 * is the whole file of a job that ran nothing. A line is taken as it is
 * written and none is checked: the file may be any commit's.
 * @param {string} text
 * @returns {ParsedRecord[]}
 */
function parseRecords(text) {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

/**
 * [LAW:parse-dont-validate] The whole records this commit's reporter writes,
 * from the records of a file read from disk, which an older commit's reporter
 * may have written. A reader of this commit's own run asks here, once, at its
 * read of the file, so no view after it asks whether a field is there.
 *
 * [LAW:single-enforcer] A record's shard is the field it gained last, so a
 * record that names one was written by a reporter that writes every field.
 * This is the one place to change when a record gains its next.
 * @param {readonly ParsedRecord[]} parsed one file's records
 * @param {string} readFrom the file they were read from, which a refusal names
 * @returns {FileRecord[]}
 */
function wholeRecords(parsed, readFrom) {
  return parsed.map((record) => {
    if (!("shard" in record)) {
      throw new Error(
        `${readFrom}: the record of ${record.file} names no shard, so a reporter older than this commit's wrote the file`,
      );
    }
    return /** @type {FileRecord} */ (record);
  });
}

/**
 * Without a record of its own, a file the run lost would vanish from every
 * count, which is how a lost file passes for a green run.
 * @param {string[]} selected paths relative to the repository root
 * @param {FileRecord[]} records
 * @param {string} run
 * @param {Shard} shard the job that was handed the files and lost them
 * @returns {NeverRanRecord[]}
 */
function neverRan(selected, records, run, shard) {
  const seen = new Set(records.map((record) => record.file));
  return selected
    .filter((file) => !seen.has(file))
    .map((file) => ({ file, layer: layerOf(file), run, shard, outcome: "never-ran" }));
}

/**
 * A run whose records are absent has to read as absent. A report over whichever
 * files happen to exist would show a tier that never ran as a quiet one.
 * @param {FileRecord[]} records
 * @param {string[]} expected the runs this report is a report of
 * @returns {string[]}
 */
function missingRuns(records, expected) {
  const present = new Set(records.map((record) => record.run));
  return expected.filter((run) => !present.has(run));
}

// What a run holds of a file it has no record of.
const NO_RECORD = Object.freeze({ ran: 0, neverRan: 0 });

/**
 * [LAW:single-enforcer] The one place a run's records are held to the files its
 * config selects. A job's reporter counts the files that job was handed, so a
 * file the worker tier's deal hands to no shard is lost in no job, and one
 * handed to two is run in each without either knowing. Only the joined records
 * beside the whole selection show either.
 *
 * A file ran once when its run holds one record of it and that record is of a
 * file that ran. A never-ran record is a job saying it was handed the file and
 * got no result of it, so it is no run of the file, alone or beside a record
 * that ran. What a file that ran did, passed or failed or skipped, is Jest's
 * exit code to judge and not this check's.
 * @param {ReadonlyArray<{ run: string, files: readonly string[] }>} selected each run's files, relative to the repository root
 * @param {FileRecord[]} records
 * @returns {{ run: string, file: string, ran: number, neverRan: number }[]} every selected file that did not run once, with the records its run holds of it: how many of a file that ran, and how many of one that never ran
 */
function notRunOnce(selected, records) {
  return selected.flatMap(({ run, files }) => {
    /** @type {Map<string, { ran: number, neverRan: number }>} */
    const held = new Map();
    for (const record of records) {
      if (record.run !== run) continue;
      const { ran, neverRan } = held.get(record.file) ?? NO_RECORD;
      const lost = record.outcome === "never-ran" ? 1 : 0;
      held.set(record.file, { ran: ran + 1 - lost, neverRan: neverRan + lost });
    }
    return [...files]
      .sort()
      .map((file) => ({ run, file, ...(held.get(file) ?? NO_RECORD) }))
      .filter(({ ran, neverRan }) => ran !== 1 || neverRan !== 0);
  });
}

/** @param {ReturnType<typeof notRunOnce>} found @returns {string[]} the report's lines, none for a run whose every file ran once */
function renderNotRunOnce(found) {
  return found.length === 0
    ? []
    : [
        "",
        "Files without exactly one record, or whose one record is of a file that never ran:",
        ...found.map(
          ({ run, file, ran, neverRan }) => `- ${file}: records in the ${run} run: ${ran} ran, ${neverRan} never ran`,
        ),
      ];
}

/**
 * A file Jest ran and timed. Its start and its end place it in its job's span,
 * and its time is a measurement, where a file Jest built the result of carries
 * a zero that measures nothing.
 * @typedef {RanRecord & { startedAt: number, endedAt: number }} TimedRecord
 */

/** @param {FileRecord} record @returns {record is TimedRecord} */
function isTimed(record) {
  return record.outcome !== "never-ran" && record.startedAt !== null && record.endedAt !== null;
}

/**
 * [LAW:one-source-of-truth] Whether a record measures how long its file takes:
 * it does where the file passed. A run that did not pass is no measure of a
 * file: it can stop early, or wait out a timeout. The weights are made from
 * the records this holds for, and the by-shard view sets a run's records
 * against those weights, so both count by this one rule.
 * @template {ParsedRecord} T
 * @param {T} record
 * @returns {record is T & { outcome: "passed" }}
 */
function measuresFile(record) {
  return record.outcome === "passed";
}

/** @param {FileRecord[]} records */
function summarise(records) {
  /** @type {Map<string, { layer: string, files: number, cases: number, durationMs: number, neverRan: number }>} */
  const byLayer = new Map();
  /** @type {Map<string, { run: string, startedAt: number, endedAt: number }>} */
  const byRun = new Map();
  for (const record of records) {
    const row = byLayer.get(record.layer) ?? {
      layer: record.layer,
      files: 0,
      cases: 0,
      durationMs: 0,
      neverRan: 0,
    };
    row.files += 1;
    if (record.outcome === "never-ran") {
      row.neverRan += 1;
    } else {
      row.cases += record.count;
      row.durationMs += record.durationMs;
    }
    if (isTimed(record)) {
      const run = byRun.get(record.run) ?? {
        run: record.run,
        startedAt: record.startedAt,
        endedAt: record.endedAt,
      };
      run.startedAt = Math.min(run.startedAt, record.startedAt);
      run.endedAt = Math.max(run.endedAt, record.endedAt);
      byRun.set(record.run, run);
    }
    byLayer.set(record.layer, row);
  }
  const runs = [...byRun.values()]
    .map((run) => ({ run: run.run, wallMs: run.endedAt - run.startedAt }))
    .sort((a, b) => a.run.localeCompare(b.run));
  return {
    layers: [...byLayer.values()].sort((a, b) => a.layer.localeCompare(b.layer)),
    runs,
    // The span of each run's test files, summed over the runs: the installs and
    // the build between the runs are not tests, and neither are jest's global
    // setup and teardown, which no record sees.
    wallMs: runs.reduce((sum, run) => sum + run.wallMs, 0),
    notPassed: records.filter((r) => r.outcome !== "passed"),
  };
}

/** @param {number} ms */
function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** @param {ReturnType<typeof summarise>} summary @returns {string} markdown */
function renderSummary({ layers, runs, wallMs, notPassed }) {
  const rows = layers.map(
    (row) =>
      `| ${row.layer} | ${row.files} | ${row.cases} | ${seconds(row.durationMs)} | ${row.neverRan} |`,
  );
  const lines = [
    "| Layer | Files | Cases | File time | Never ran |",
    "|---|---:|---:|---:|---:|",
    ...rows,
    "",
    `Jest wall time, pre-merge (first file start to last file end): ${seconds(wallMs)} (${runs
      .map((run) => `${run.run} ${seconds(run.wallMs)}`)
      .join(", ")})`,
  ];
  if (notPassed.length > 0) {
    lines.push("", "Files that did not pass:");
    lines.push(...notPassed.map((r) => `- ${r.file}: ${r.outcome}`));
  }
  return lines.join("\n");
}

/**
 * @template T
 * @param {readonly T[]} items
 * @param {(item: T) => number} measure
 */
function sumOf(items, measure) {
  return items.reduce((sum, item) => sum + measure(item), 0);
}

/**
 * The item that measures most, and of two that measure alike the earlier.
 * @template T
 * @param {readonly T[]} items at least one
 * @param {(item: T) => number} measure
 * @returns {T}
 */
function largest(items, measure) {
  return items.reduce((most, item) => (measure(item) > measure(most) ? item : most));
}

/**
 * The middle of some numbers, and of an even count the lower of its two
 * middle ones.
 *
 * [LAW:one-source-of-truth] exception: the deal takes the middle weight of its
 * table by this rule too (scripts/lib/shard-weights.cjs), and each module
 * spells the one line. A shared spelling would have the views over the
 * records load the deal's module, which they are handed a weigher to stay
 * clear of. A unit case holds the two to one answer.
 * @param {readonly number[]} values at least one
 * @returns {number}
 */
function middle(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return /** @type {number} */ (sorted[(sorted.length - 1) >> 1]);
}

// How many of a run's slowest files the report names.
const SLOWEST_FILES = 10;

/**
 * One shard of a run, over the files of it that passed: how many they are,
 * their time, what the deal weighs them, how slow its runner was, the one that
 * took longest, and the time from the first of them to start to the last to
 * end.
 *
 * [LAW:nothing-unseen] How slow a shard's runner was is the middle of its
 * files' own time over weight, and 1 is a runner as fast as the weights'. One
 * runner runs every file of a shard, so a slow one slows each of them by about
 * as much and moves the middle with them, while a file that grew raises only
 * itself and leaves the middle where it was. The shard's whole time over its
 * whole weight cannot stand in for it: a file that grew raises that as a slow
 * runner does, and the shard's span with it, so the growth would read as a
 * slower runner under level work.
 * @typedef {{
 *   index: number, files: number, durationMs: number, weightMs: number, runnerSlowdown: number,
 *   longest: { file: string, durationMs: number }, spanMs: number,
 * }} ShardRow
 * @typedef {{ file: string, shardIndex: number, durationMs: number, weightMs: number }} SlowFile
 */

/**
 * A run by its shards, each shard's time beside the weight its files were
 * dealt by.
 *
 * [LAW:one-source-of-truth] A run's shards are the ones its records name, and
 * no list of shards is kept beside the records. So a shard has a row because
 * a record of a file that passed names it, and every row has a file, a
 * longest file and a span.
 *
 * Only the files that passed are counted, in the rows and among the slowest:
 * the rule the weights are made by says which records measure a file, and a
 * file that stopped early set against its weight would read as a runner that
 * was never there. The files left out are named where the report says what
 * did not pass.
 * @param {readonly FileRecord[]} records one run's records
 * @param {(file: string) => number} weightOf a file's weight in milliseconds, as the deal weighs it
 * @returns {{ shards: ShardRow[], slowest: SlowFile[] }} the shards in order, and the run's slowest files, slowest first
 */
function byShard(records, weightOf) {
  // A file that passed is one Jest timed, which a record's type does not say:
  // the first filter narrows its start and its end to numbers and drops none.
  const counted = records.filter(isTimed).filter(measuresFile);
  /** @type {Map<number, TimedRecord[]>} */
  const held = new Map();
  for (const record of counted) {
    const files = held.get(record.shard.index) ?? [];
    files.push(record);
    held.set(record.shard.index, files);
  }
  const shards = [...held]
    .sort(([a], [b]) => a - b)
    .map(([index, files]) => {
      const longest = largest(files, (file) => file.durationMs);
      return {
        index,
        files: files.length,
        durationMs: sumOf(files, (file) => file.durationMs),
        weightMs: sumOf(files, (file) => weightOf(file.file)),
        runnerSlowdown: middle(files.map((file) => file.durationMs / weightOf(file.file))),
        longest: { file: longest.file, durationMs: longest.durationMs },
        spanMs: Math.max(...files.map((file) => file.endedAt)) - Math.min(...files.map((file) => file.startedAt)),
      };
    });
  const slowest = [...counted]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, SLOWEST_FILES)
    .map((record) => ({
      file: record.file,
      shardIndex: record.shard.index,
      durationMs: record.durationMs,
      weightMs: weightOf(record.file),
    }));
  return { shards, slowest };
}

/**
 * An estimate of the longest span this deal comes to on the runners this run
 * drew, whichever shard draws which. A shard's span over how slow its runner
 * was is its span on a runner as fast as the weights', a file that grew
 * included, so the largest of those is the most work any shard holds. The
 * estimate is that span on the slowest runner the run drew. No shard need have
 * run it, and it takes a span to grow as its runner slows.
 * @param {readonly ShardRow[]} shards at least one
 * @returns {{ spanMs: number, spanOf: number, runnerOf: number }} the span, and the index of each of the two shards it is read from: the shard whose span it is, the longest on a runner as fast as the weights', and the shard whose runner it is, the slowest
 */
function atSlowestRunner(shards) {
  /** @param {ShardRow} shard */
  const atWeightsSpeed = (shard) => shard.spanMs / shard.runnerSlowdown;
  const spanShard = largest(shards, atWeightsSpeed);
  const runnerShard = largest(shards, (shard) => shard.runnerSlowdown);
  return {
    spanMs: atWeightsSpeed(spanShard) * runnerShard.runnerSlowdown,
    spanOf: spanShard.index,
    runnerOf: runnerShard.index,
  };
}

/**
 * The files of a run that a table of weights does not hold, each once, in the
 * order of their paths. The deal weighs each as the table's middle file, so a
 * heavy one among them is dealt as a light one until the table is generated
 * again.
 * @param {readonly FileRecord[]} records one run's records
 * @param {{ has(file: string): boolean }} weights
 * @returns {string[]}
 */
function unweighed(records, weights) {
  return [...new Set(records.map((record) => record.file))].filter((file) => !weights.has(file)).sort();
}

/**
 * The report prints these numbers and judges none of them. One file's time
 * nearly doubles with the runner its job draws, so no number of seconds tells
 * a shard that grew from one on a slow runner, and a warning at one would fire
 * on every slow runner until nobody read it. The first lines say how the two
 * ratios and the span are read, and the reading is the reader's.
 * @param {string} run the run's name
 * @param {ReturnType<typeof byShard>} view
 * @param {readonly string[]} noWeight the run's files the table of weights does not hold
 * @returns {string[]} the report's lines, none for a run none of whose files passed
 */
function renderByShard(run, { shards, slowest }, noWeight) {
  if (shards.length === 0) return [];
  const estimate = atSlowestRunner(shards);
  return [
    "",
    `The ${run} run by shard, over the files that passed.`,
    "- Runner is the middle of a shard's files' own time over weight, because a slow runner slows every file of its shard alike.",
    "- File time / weight standing well above Runner is a shard that holds more than its weight says, because a file grew or a heavy file has no weight.",
    "- Span is the first file's start to the last one's end, which is the job's time less its setup where every file of the shard passed.",
    "",
    "| Shard | Files | File time | Weight | File time / weight | Runner | Longest file | Span |",
    "|---:|---:|---:|---:|---:|---:|---|---:|",
    ...shards.map(
      (shard) =>
        `| ${shard.index} | ${shard.files} | ${seconds(shard.durationMs)} | ${seconds(shard.weightMs)} | ` +
        `${(shard.durationMs / shard.weightMs).toFixed(2)} | ${shard.runnerSlowdown.toFixed(2)} | ` +
        `${shard.longest.file} ${seconds(shard.longest.durationMs)} | ${seconds(shard.spanMs)} |`,
    ),
    "",
    `Longest span at this run's slowest runner, estimated: ${seconds(estimate.spanMs)} ` +
      `(shard ${estimate.spanOf}'s span on shard ${estimate.runnerOf}'s runner)`,
    "",
    "Slowest files:",
    ...slowest.map(
      (slow) => `- ${slow.file}: ${seconds(slow.durationMs)} (weight ${seconds(slow.weightMs)}, shard ${slow.shardIndex})`,
    ),
    "",
    // [LAW:dataflow-not-control-flow] One heading whatever the count, so a
    // table that holds every file reads as a count of 0.
    `Files with no weight in the table, each weighed as the table's middle file: ${noWeight.length}`,
    ...noWeight.map((file) => `- ${file}`),
  ];
}

module.exports = {
  atSlowestRunner,
  byShard,
  fileOf,
  layerOf,
  measuresFile,
  missingRuns,
  neverRan,
  notRunOnce,
  outcomeOf,
  parseRecords,
  recordOf,
  renderByShard,
  renderNotRunOnce,
  renderSummary,
  serializeRecords,
  shardOf,
  summarise,
  unweighed,
  wholeRecords,
};
