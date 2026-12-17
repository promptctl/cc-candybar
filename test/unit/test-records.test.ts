// [LAW:verifiable-goals] The record of a test file and the views over a run's
// records that need no file to check (scripts/lib/test-records.cjs). The
// reporter's cases, which write files, are in test/integration.

import path from "node:path";

import { weigher } from "../../scripts/lib/shard-weights.cjs";
import {
  atSlowestRunner,
  byShard,
  neverRan,
  parseRecords,
  recordOf,
  renderByShard,
  serializeRecords,
  shardOf,
  unweighed,
} from "../../scripts/lib/test-records.cjs";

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

// A run of two shards. Shard 1 drew the slower runner: its files took three
// times their weight, and shard 2's took one and a half times theirs. Shard 2
// holds more work: its span on a runner as fast as the weights' is the longer.
// The table does not hold d, which weighs the table's middle weight, a's.
describe("a run by shard", () => {
  const file = (name: string) => `test/integration/${name}.test.ts`;
  const TABLE = new Map([
    [file("a"), 20_000],
    [file("b"), 10_000],
    [file("c"), 56_000],
  ]);
  const weightOf = weigher(TABLE);
  const ran = (name: string, index: number, runtime: number, start: number) =>
    recordOf(jestResult(file(name), runtime, start), ROOT, "worker", shardOf({ shardIndex: index, shardCount: 2 }));
  const RUN = [ran("a", 1, 60_000, 1_000), ran("b", 1, 30_000, 2_000), ran("c", 2, 90_000, 500), ran("d", 2, 24_000, 90_500)];
  const SHARDS = [
    { index: 1, files: 2, durationMs: 90_000, weightMs: 30_000, longest: { file: file("a"), durationMs: 60_000 }, spanMs: 60_000 },
    { index: 2, files: 2, durationMs: 114_000, weightMs: 76_000, longest: { file: file("c"), durationMs: 90_000 }, spanMs: 114_000 },
  ];

  test("gives each shard its files, their time and their weight, its longest file and its span", () => {
    expect(byShard(RUN, weightOf).shards).toEqual(SHARDS);
  });

  test("puts the shards in order, whatever order the records come in", () => {
    expect(byShard([...RUN].reverse(), weightOf).shards).toEqual(SHARDS);
  });

  test("counts in a shard only the files Jest timed: one a job lost and one Jest built the result of are in no row", () => {
    const shard = shardOf({ shardIndex: 1, shardCount: 2 });
    // Jest builds the result of a file that holds no test, with zeros for its times.
    const built = recordOf(
      {
        ...jestResult(file("b"), 0, 0),
        testResults: [],
        numPassingTests: 0,
        testExecError: { message: "Your test suite must contain at least one test." },
      },
      ROOT,
      "worker",
      shard,
    );
    expect([built.outcome, built.startedAt, built.endedAt]).toEqual(["empty", null, null]);
    const lost = neverRan([file("c")], [], "worker", shard);
    expect(byShard([...RUN, built, ...lost], weightOf)).toEqual(byShard(RUN, weightOf));
  });

  test("has no shard for a run none of whose files Jest timed", () => {
    const lost = neverRan([file("a")], [], "worker", shardOf(undefined));
    expect(byShard(lost, weightOf)).toEqual({ shards: [], slowest: [] });
    expect(renderByShard("worker", byShard(lost, weightOf), unweighed(lost, TABLE))).toEqual([]);
  });

  test("names its slowest files, slowest first, each with its weight and its shard", () => {
    expect(byShard(RUN, weightOf).slowest).toEqual([
      { file: file("c"), shardIndex: 2, durationMs: 90_000, weightMs: 56_000 },
      { file: file("a"), shardIndex: 1, durationMs: 60_000, weightMs: 20_000 },
      { file: file("b"), shardIndex: 1, durationMs: 30_000, weightMs: 10_000 },
      { file: file("d"), shardIndex: 2, durationMs: 24_000, weightMs: 20_000 },
    ]);
  });

  test("names ten slowest files of a run that holds more", () => {
    const twelve = Array.from({ length: 12 }, (_, n) => ran(`f${n}`, 1 + (n % 2), 1_000 * (n + 1), 500));
    expect(byShard(twelve, weightOf).slowest.map((slow) => slow.durationMs)).toEqual([
      12_000, 11_000, 10_000, 9_000, 8_000, 7_000, 6_000, 5_000, 4_000, 3_000,
    ]);
  });

  describe("the most loaded shard at the slowest runner", () => {
    test("is the span of the shard with the most work, at the slowdown of the shard whose runner was slowest", () => {
      // Shard 2's 114 s span at its own one and a half is 76 s of work, more
      // than shard 1's 20 s, and shard 1's runner took three times the weights.
      expect(atSlowestRunner(SHARDS)).toEqual({ spanMs: 228_000, mostLoaded: 2, slowest: 1 });
    });

    test("is the span a shard had, where the shard with the most work also drew the slowest runner", () => {
      const [slow, fast] = SHARDS as [(typeof SHARDS)[number], (typeof SHARDS)[number]];
      const both = [{ ...fast, durationMs: 380_000, spanMs: 380_000 }, slow];
      expect(atSlowestRunner(both)).toEqual({ spanMs: 380_000, mostLoaded: 2, slowest: 2 });
    });

    test("is the longest span, where every runner was as slow as every other", () => {
      const level = [
        { ...SHARDS[0]!, durationMs: 60_000, weightMs: 30_000, spanMs: 41_000 },
        { ...SHARDS[1]!, durationMs: 152_000, weightMs: 76_000, spanMs: 58_000 },
      ];
      expect(atSlowestRunner(level).spanMs).toBe(58_000);
    });
  });

  describe("the files a table does not hold", () => {
    test("are named once each in the order of their paths, whatever became of them in the run", () => {
      const lost = neverRan([file("z"), file("c")], [], "worker", shardOf(undefined));
      expect(unweighed([...lost, ran("e", 2, 5, 500), ...RUN, ran("e", 1, 5, 500)], TABLE)).toEqual([
        file("d"),
        file("e"),
        file("z"),
      ]);
    });

    test("are none where the table holds every file of the run", () => {
      expect(unweighed(RUN.slice(0, 3), TABLE)).toEqual([]);
    });
  });

  describe("as the report prints it", () => {
    test("is a row a shard, the most loaded shard at the slowest runner, the slowest files and the files with no weight", () => {
      expect(renderByShard("worker", byShard(RUN, weightOf), unweighed(RUN, TABLE))).toEqual([
        "",
        "The worker run by shard. File time over weight is how slow a shard's runner was.",
        "",
        "| Shard | Files | File time | Weight | File time / weight | Longest file | Span |",
        "|---:|---:|---:|---:|---:|---|---:|",
        "| 1 | 2 | 90.0 s | 30.0 s | 3.00 | test/integration/a.test.ts 60.0 s | 60.0 s |",
        "| 2 | 2 | 114.0 s | 76.0 s | 1.50 | test/integration/c.test.ts 90.0 s | 114.0 s |",
        "",
        "Most loaded shard at this run's slowest runner: 228.0 s (shard 2's span on shard 1's runner)",
        "",
        "Slowest files:",
        "- test/integration/c.test.ts: 90.0 s (weight 56.0 s, shard 2)",
        "- test/integration/a.test.ts: 60.0 s (weight 20.0 s, shard 1)",
        "- test/integration/b.test.ts: 30.0 s (weight 10.0 s, shard 1)",
        "- test/integration/d.test.ts: 24.0 s (weight 20.0 s, shard 2)",
        "",
        "Files with no weight in the table, each weighed as its middle file is:",
        "- test/integration/d.test.ts",
      ]);
    });

    test("says that the table holds every file", () => {
      const held = RUN.slice(0, 3);
      expect(renderByShard("worker", byShard(held, weightOf), unweighed(held, TABLE)).at(-1)).toBe(
        "Files with no weight in the table: none",
      );
    });

    // A table can weigh a file at nothing, and the deal takes it. A shard of
    // such files has no ratio a number can hold, and the report says so.
    test("prints no stand-in for the ratio of a shard whose files weigh nothing", () => {
      const nothing = (name: string) => (name === file("a") || name === file("b") ? 0 : weightOf(name));
      const lines = renderByShard("worker", byShard(RUN, nothing), []);
      expect(lines).toContain("| 1 | 2 | 90.0 s | 0.0 s | Infinity | test/integration/a.test.ts 60.0 s | 60.0 s |");
      expect(lines).toContain(
        "Most loaded shard at this run's slowest runner: Infinity s (shard 2's span on shard 1's runner)",
      );
    });
  });
});
