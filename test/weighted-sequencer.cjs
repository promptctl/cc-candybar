// [LAW:single-enforcer] The worker tier's sequencer: which shard runs a file,
// and the order a job starts its files in. Jest's own deals by a hash of the
// path into shards of equal count, and starts by file size wherever it holds
// no time for a file. Its record of times is a cache, which no CI checkout
// has. So equal counts are several-fold unequal work, and a small file that
// runs long starts last and ends its job late. Both go by weight here
// (scripts/lib/shard-weights.cjs).
//
// That every file runs in exactly one shard was Jest's to hold and is this
// deal's now. The gate's report checks it on every run
// (scripts/test-report.mjs).

const fs = require("node:fs");
const path = require("node:path");

const Sequencer = require("@jest/test-sequencer").default;

const { WEIGHTS_FILE, deal, parseWeights, weigher } = require("../scripts/lib/shard-weights.cjs");

const weights = parseWeights(fs.readFileSync(WEIGHTS_FILE, "utf8"));
const weightOf = weigher(weights);

/** @typedef {Parameters<Sequencer["shard"]>[0][number]} Test */

/**
 * A test's file as the table names it: its path from the root, with forward
 * slashes.
 * @param {Test} test
 */
const fileOf = (test) => path.relative(test.context.config.rootDir, test.path).split(path.sep).join("/");

/** @param {ReadonlyArray<{ weight: number }>} entries */
const seconds = (entries) => `${Math.round(entries.reduce((sum, entry) => sum + entry.weight, 0) / 1000)} s`;

class WeightedSequencer extends Sequencer {
  /**
   * @override
   * @param {Test[]} tests
   * @param {Parameters<Sequencer["shard"]>[1]} options
   */
  shard(tests, { shardIndex, shardCount }) {
    const entries = tests.map((test) => {
      const file = fileOf(test);
      return { file, weight: weightOf(file), test };
    });
    // Jest refuses an index outside 1..shardCount before it builds a sequencer.
    const mine = /** @type {typeof entries} */ (deal(entries, shardCount)[shardIndex - 1]);
    // [LAW:nothing-unseen] One line a job, so its log says which deal ran and
    // what it was handed.
    process.stderr.write(
      `Dealt by recorded time: shard ${shardIndex} of ${shardCount} runs ${mine.length} of ${entries.length} files, ` +
        `${seconds(mine)} of ${seconds(entries)} by weight; ` +
        `${entries.filter(({ file }) => !weights.has(file)).length} of the ${entries.length} have no weight\n`,
    );
    return mine.map(({ test }) => test);
  }

  /**
   * Longest first, so the file that sets a job's end starts at its beginning.
   * A file's length is the time Jest's cache holds for it, which Jest's own
   * sort leaves on the test, and its weight where the cache holds none. A file
   * that failed last time is not started ahead of a longer one.
   * @override
   * @param {Test[]} tests
   */
  async sort(tests) {
    const timed = await super.sort(tests);
    /** @param {Test} test */
    const length = (test) => test.duration ?? weightOf(fileOf(test));
    return [...timed].sort((a, b) => length(b) - length(a));
  }
}

module.exports = WeightedSequencer;
