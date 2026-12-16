// [LAW:verifiable-goals] The record of a test file and the views over a run's
// records that need no file to check (scripts/lib/test-records.cjs). The
// reporter's cases, which write files, are in test/integration.

import path from "node:path";

import { neverRan, recordOf, shardOf } from "../../scripts/lib/test-records.cjs";

const ROOT = "/repo";

// The result Jest hands a reporter for a file that ran and passed.
const jestResult = (file: string, runtime = 100, start = 1_000) => ({
  testFilePath: path.join(ROOT, file),
  testResults: [{ ancestorTitles: ["a"], title: "b", status: "passed", failureMessages: [], duration: 5 }],
  perfStats: { runtime, start, end: start + runtime },
  numFailingTests: 0,
  numPassingTests: 1,
});

describe("the shard a record names", () => {
  test("a run that is not sharded is shard 1 of 1", () => {
    expect(shardOf(undefined)).toEqual({ index: 1, count: 1 });
  });

  test("a sharded job is the shard Jest's config says it is", () => {
    expect(shardOf({ shardIndex: 3, shardCount: 8 })).toEqual({ index: 3, count: 8 });
  });

  test("a record of a file that ran and of one that never ran each carry the shard their job was", () => {
    const shard = shardOf({ shardIndex: 2, shardCount: 8 });
    const ran = recordOf(jestResult("test/integration/a.test.ts"), ROOT, "worker", shard);
    expect(ran.shard).toEqual({ index: 2, count: 8 });
    expect(neverRan(["test/integration/a.test.ts", "test/integration/b.test.ts"], [ran], "worker", shard)).toEqual([
      { file: "test/integration/b.test.ts", layer: "integration", run: "worker", shard: { index: 2, count: 8 }, outcome: "never-ran" },
    ]);
  });
});
