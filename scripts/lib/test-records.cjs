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
 * @typedef {RanRecord | NeverRanRecord} FileRecord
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
 * is the whole file of a job that ran nothing.
 * @param {string} text
 * @returns {FileRecord[]}
 */
function parseRecords(text) {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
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
    if (record.outcome !== "never-ran" && record.startedAt !== null && record.endedAt !== null) {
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

module.exports = {
  fileOf,
  layerOf,
  missingRuns,
  neverRan,
  notRunOnce,
  outcomeOf,
  parseRecords,
  recordOf,
  renderNotRunOnce,
  renderSummary,
  serializeRecords,
  shardOf,
  summarise,
};
