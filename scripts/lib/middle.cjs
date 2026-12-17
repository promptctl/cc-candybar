// [LAW:one-source-of-truth] The middle of a list of numbers. The deal's weigher
// takes a table's middle weight by it (scripts/lib/shard-weights.cjs) and the
// by-shard view of a run takes the middle of a shard's files' time over weight
// by it (scripts/lib/test-records.cjs), so the word means one thing in the
// report.
// It requires nothing, so either loads it without loading the other.
// CommonJS because the sequencer and the reporter load it untransformed.

/**
 * The middle of some numbers, and of an even count the lower of its two
 * middle ones. No numbers have no middle.
 * @param {readonly number[]} values
 * @returns {number | undefined}
 */
function middle(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1];
}

module.exports = { middle };
