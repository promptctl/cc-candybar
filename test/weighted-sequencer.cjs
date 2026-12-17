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

const { WEIGHTS_FILE, deal, parseWeights, startOrder, weigher } = require("../scripts/lib/shard-weights.cjs");
const { fileOf } = require("../scripts/lib/test-records.cjs");

const weights = parseWeights(fs.readFileSync(WEIGHTS_FILE, "utf8"));
const weightOf = weigher(weights);

/** @typedef {Parameters<Sequencer["shard"]>[0][number]} Test */

/**
 * A test as the deal and the start order take it: what its file weighs in the
 * deal, and apart from that whether the table holds the file. Its file is
 * named as the records name it, which is how the table is keyed.
 * @param {Test} test
 */
const weighed = (test) => {
  const file = fileOf(test.context.config.rootDir, test.path);
  return { file, weight: weightOf(file), inTable: weights.has(file), test };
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
   * Jest's own order: a file that failed last time first, then by the times
   * its cache holds. Where it holds no time for a file it goes by the file's
   * size, and only that is replaced: in the places Jest gave those files, the
   * ones the table does not hold start first and the rest heaviest first
   * (`startOrder` says why). A CI job holds no time for any file, so that is
   * its whole order, and of the files the table holds the one that sets the
   * job's end starts at its beginning.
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
