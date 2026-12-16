// [LAW:verifiable-goals] The record of a test file and the views over a run's
// records that need no file to check (scripts/lib/test-records.cjs). The
// reporter's cases, which write files, are in test/integration.

import path from "node:path";

import { neverRan, parseRecords, recordOf, serializeRecords, shardOf } from "../../scripts/lib/test-records.cjs";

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

describe("a records file", () => {
  const job = (index: number, files: string[]) => {
    const shard = shardOf({ shardIndex: index, shardCount: 2 });
    const [lost, ...ran] = files;
    const records = ran.map((file) => recordOf(jestResult(file), ROOT, "worker", shard));
    return [...records, ...neverRan([lost!], records, "worker", shard)];
  };
  const first = job(1, ["test/integration/a.test.ts", "test/integration/b.test.ts", "test/integration/c.test.ts"]);
  const second = job(2, ["test/integration/d.test.ts", "test/integration/e.test.ts"]);

  test("holds one record a line, each line ended by a newline", () => {
    expect(serializeRecords(first)).toBe(first.map((record) => `${JSON.stringify(record)}\n`).join(""));
  });

  test("reads back as the records it was written from, a file that never ran included", () => {
    expect(first.map((record) => record.outcome)).toEqual(["passed", "passed", "never-ran"]);
    expect(parseRecords(serializeRecords(first))).toEqual(first);
  });

  test("of one job set after another's reads as both jobs' records, which is how the gate joins a run's shards", () => {
    expect(parseRecords(serializeRecords(first) + serializeRecords(second))).toEqual([...first, ...second]);
  });

  test("of a job that ran no file reads as no record, alone or between two others", () => {
    expect(parseRecords(serializeRecords([]))).toEqual([]);
    expect(parseRecords(serializeRecords(first) + serializeRecords([]) + serializeRecords(second))).toEqual([
      ...first,
      ...second,
    ]);
  });
});
