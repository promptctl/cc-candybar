// [LAW:one-source-of-truth] How the worker tier's files are weighed, how
// weighed files are dealt to shards, and the order a job starts them in. The
// tier's sequencer deals and orders with it (test/weighted-sequencer.cjs), the
// generator writes the table with it (scripts/test-weights.mjs), and the
// gate's report weighs a run's shards with it (scripts/test-report.mjs).
// CommonJS because the sequencer loads it untransformed.

const path = require("node:path");
const { REPO } = require("./repo.cjs");

// The committed table, written by its generator and never by hand: a weight
// edited to level one run is a table no records regenerate.
const WEIGHTS_FILE = path.join(REPO, "test", "shard-weights.generated.json");

// [LAW:one-source-of-truth] The run the weights are of: the one the workflow
// shards, so the one whose files are dealt by weight. The generator weighs its
// records, and the gate's report sets its shards against the weights.
const WEIGHED_RUN = "worker";

/** @typedef {ReadonlyMap<string, number>} Weights each weighed file's milliseconds, by its path from the repository root */

/** Code units, so the order is the same under every locale. @param {string} a @param {string} b */
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * [LAW:parse-dont-validate] The table enters the deal here. The deal adds and
 * compares weights, so one that is not a number would unbalance every shard
 * and say nothing. A weight is the time a passed run took, which is never
 * nothing, and the gate's report divides a file's time by it.
 * @param {string} text
 * @returns {Weights}
 */
function parseWeights(text) {
  /** @type {unknown} */
  const table = JSON.parse(text);
  if (table === null || typeof table !== "object" || Array.isArray(table)) {
    throw new Error("the weights are not an object of files and their milliseconds");
  }
  return new Map(
    Object.entries(table).map(([file, ms]) => {
      if (!Number.isSafeInteger(ms) || ms <= 0) {
        throw new Error(`${file} weighs ${JSON.stringify(ms)}, which is not a positive whole number of milliseconds`);
      }
      return [file, ms];
    }),
  );
}

/**
 * One file a line in the order of their paths, so two generations differ only
 * where a weight does.
 * @param {Weights} weights
 * @returns {string}
 */
function serializeWeights(weights) {
  const byPath = [...weights].sort(([a], [b]) => compareText(a, b));
  return `${JSON.stringify(Object.fromEntries(byPath), null, 2)}\n`;
}

/**
 * A file's weight is the least a passed run of it took. The shards of one run
 * sit on runners of different speeds, so one run's times do not compare across
 * files; over several runs the least is each file's time on the fast kind, and
 * those compare. A run that did not pass is no measure of a file: it can stop
 * early, or wait out a timeout.
 *
 * [LAW:types-are-the-program] It reads runs of other commits, whose records
 * hold what their reporter wrote, so it asks of a record only what it reads.
 * @param {ReadonlyArray<
 *   | Pick<import("./test-records.cjs").RanRecord, "file" | "outcome" | "durationMs">
 *   | Pick<import("./test-records.cjs").NeverRanRecord, "file" | "outcome">
 * >} records the tier's records, of several runs
 * @param {readonly string[]} files the tier's files; a record of any other is left out
 * @returns {Weights} the files that have a passed record
 */
function weigh(records, files) {
  const tier = new Set(files);
  /** @type {Map<string, number>} */
  const weights = new Map();
  for (const record of records) {
    if (record.outcome !== "passed" || !tier.has(record.file)) continue;
    weights.set(record.file, Math.min(weights.get(record.file) ?? Infinity, record.durationMs));
  }
  return weights;
}

/**
 * [LAW:dataflow-not-control-flow] Every file has a weight, so every file is
 * dealt the same way: one the table does not hold weighs what the table's
 * middle file does, and an empty table weighs every file alike. A stale table
 * costs balance and never a test.
 * @param {Weights} weights
 * @returns {(file: string) => number}
 */
function weigher(weights) {
  const known = [...weights.values()].sort((a, b) => a - b);
  const unweighed = known[(known.length - 1) >> 1] ?? 1;
  return (file) => weights.get(file) ?? unweighed;
}

/**
 * [LAW:one-source-of-truth] The one order by weight: heaviest first, and of
 * two that weigh the same the one whose path is first. The deal takes files in
 * it, and a job starts in it the files it has no time for.
 * @param {{ readonly file: string, readonly weight: number }} a
 * @param {{ readonly file: string, readonly weight: number }} b
 */
const heavierFirst = (a, b) => b.weight - a.weight || compareText(a.file, b.file);

/**
 * Deals weighed entries to shards by longest-processing-time-first (LPT)
 * scheduling: heaviest first, each to the shard that is lightest so far, the
 * one with fewer entries where two weigh the same. The heaviest-first order is
 * what bounds the result. A shard is the lightest when it takes an entry, and
 * the last it takes is its lightest, so no shard ends heavier than another by
 * more than its own lightest entry, and the heaviest shard is within 4/3 of
 * the least any deal could make it (Graham's bound for LPT).
 *
 * [LAW:types-are-the-program] Each entry is pushed to one shard in one pass, so
 * the shards are a partition of the entries whatever the weights are; the
 * weights decide only how level it is.
 *
 * The deal is a function of the entries' files and weights and of the count:
 * not of the order they are listed in, a locale, a clock or chance. Every job
 * of a run computes all of it and takes its own shard, so the jobs agree only
 * because of that.
 * @template {{ readonly file: string, readonly weight: number }} T
 * @param {readonly T[]} entries
 * @param {number} shardCount
 * @returns {T[][]} the shards in order, each one's entries heaviest first
 */
function deal(entries, shardCount) {
  /** @type {{ weight: number, entries: T[] }[]} */
  const shards = Array.from({ length: shardCount }, () => ({ weight: 0, entries: [] }));
  const heaviestFirst = [...entries].sort(heavierFirst);
  for (const entry of heaviestFirst) {
    const lightest = shards.reduce((least, shard) =>
      shard.weight < least.weight || (shard.weight === least.weight && shard.entries.length < least.entries.length)
        ? shard
        : least,
    );
    lightest.entries.push(entry);
    lightest.weight += entry.weight;
  }
  return shards.map((shard) => shard.entries);
}

/**
 * The order a job starts its files in. The order given stands, and only the
 * untimed entries move: heaviest first among themselves, into the places the
 * untimed held. With none timed that is heaviest first throughout, and with
 * all timed it is the order given.
 *
 * [LAW:types-are-the-program] An entry says whether a time is held for its
 * file and never what the time is. A time held is the milliseconds of the
 * machine that ran the file and a weight is a fast CI runner's, so an order
 * that set one against the other would compare two machines. With no time on
 * an entry, no order written here can.
 * @template {{ readonly file: string, readonly weight: number, readonly timed: boolean }} T
 * @param {readonly T[]} entries
 * @returns {T[]} the entries given
 */
function startOrder(entries) {
  const untimed = entries
    .filter((entry) => !entry.timed)
    .sort(heavierFirst)
    .values();
  // One untimed entry is drawn for each untimed place, so the draw never ends early.
  return entries.map((entry) => (entry.timed ? entry : /** @type {T} */ (untimed.next().value)));
}

module.exports = { WEIGHED_RUN, WEIGHTS_FILE, deal, parseWeights, serializeWeights, startOrder, weigh, weigher };
