// [LAW:single-enforcer] The worker tier's sequencer: which shard runs a file,
// and the order a job starts its files in. Jest's own deals by a hash of the
// path into shards of equal count, and starts by file size wherever it holds
// no time for a file. Its record of times is a cache, which no CI checkout
// has. So equal counts are several-fold unequal work, and a small file that
// runs long starts last and ends its job late. Both go by the committed table
// of weights here (scripts/lib/shard-weights.cjs).
//
// That every file runs in exactly one shard was Jest's to hold and is this
// deal's now. The gate's report checks it on every run
// (scripts/test-report.mjs).

const fs = require("node:fs");

const Sequencer = require("@jest/test-sequencer").default;

const { WEIGHTS_FILE, deal, parseWeights, startOrder, weighing } = require("../scripts/lib/shard-weights.cjs");
const { fileOf } = require("../scripts/lib/test-records.cjs");

const weighingOf = weighing(parseWeights(fs.readFileSync(WEIGHTS_FILE, "utf8")));

/** @typedef {Parameters<Sequencer["shard"]>[0][number]} Test */

/**
 * A test as the deal and the start order take it: its file, with what the
 * table says of it. Its file is named as the records name it, which is how
 * the table is keyed.
 * @param {Test} test
 */
const weighed = (test) => {
  const file = fileOf(test.context.config.rootDir, test.path);
  return { file, ...weighingOf(file), test };
};

/** @param {ReadonlyArray<{ weight: number }>} entries */
const seconds = (entries) => `${Math.round(entries.reduce((sum, entry) => sum + entry.weight, 0) / 1000)} s`;

class WeightedSequencer extends Sequencer {
  /**
   * @override
   * @param {Test[]} tests
   * @param {Parameters<Sequencer["shard"]>[1]} options
   */
  shard(tests, { shardIndex, shardCount }) {
    const entries = tests.map(weighed);
    // Jest refuses an index outside 1..shardCount before it builds a sequencer.
    const mine = /** @type {typeof entries} */ (deal(entries, shardCount)[shardIndex - 1]);
    // [LAW:nothing-unseen] One line a job, so its log says which deal ran and
    // what it was handed.
    process.stderr.write(
      `Dealt by recorded time: shard ${shardIndex} of ${shardCount} runs ${mine.length} of ${entries.length} files, ` +
        `${seconds(mine)} of ${seconds(entries)} by weight; ` +
        `${entries.filter((entry) => !entry.inTable).length} of the ${entries.length} have no weight\n`,
    );
    return mine.map(({ test }) => test);
  }

  /**
   * Jest's own order: a file that failed last time before one that did not,
   * then a file its cache holds no time for before one it holds a time for,
   * then the larger of two files it holds no time for and the longer of two
   * it does. Only the files it holds no time for move, within the places Jest
   * gave them: the ones the table does not hold go first and keep Jest's order
   * by size, and the ones it holds follow, heaviest first (`startOrder` says
   * why). A CI job holds no time for any file, so that is its whole order.
   *
   * Jest's sort leaves on each test the time it holds for it, and nothing
   * where it holds none, so the tests are read after it.
   * @override
   * @param {Test[]} tests
   */
  async sort(tests) {
    const jestOrder = await super.sort(tests);
    return startOrder(jestOrder.map((test) => ({ ...weighed(test), timed: test.duration != null }))).map(
      ({ test }) => test,
    );
  }
}

module.exports = WeightedSequencer;
