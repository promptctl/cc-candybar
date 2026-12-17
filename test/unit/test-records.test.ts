// [LAW:verifiable-goals] The record of a test file and the views over a run's
// records that need no file to check (scripts/lib/test-records.cjs). The
// reporter's cases, which write files, are in test/integration.

import path from "node:path";

import { weigh, weigher } from "../../scripts/lib/shard-weights.cjs";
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
  wholeRecords,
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

  describe("read for the whole records this commit's reporter writes", () => {
    const READ = "/records/worker.jsonl";

    test("gives the records it was written from unchanged, a file that never ran included", () => {
      expect(wholeRecords(parseRecords(serializeRecords(first)), READ)).toEqual(first);
    });

    test("is refused where a record names no shard, naming the file read and the record's test file", () => {
      // A line as a reporter wrote it before a record named its shard, after
      // one this commit's reporter wrote.
      const older = `${JSON.stringify({ ...first[1]!, shard: undefined })}\n`;
      expect(older).not.toContain("shard");
      expect(() => wholeRecords(parseRecords(serializeRecords(first.slice(0, 1)) + older), READ)).toThrow(
        new Error(
          "/records/worker.jsonl: the record of test/integration/c.test.ts names no shard, " +
            "so a reporter older than this commit's wrote the file",
        ),
      );
    });
  });
});

// A run of two shards in which no file grew. Shard 1 drew the slower runner:
// each of its files took three times its weight, and each of shard 2's took
// one and a half times its own. Shard 2 holds more work: its span on a runner
// as fast as the weights' is the longer. The table does not hold d, which
// weighs the table's middle weight, a's.
describe("a run by shard", () => {
  const file = (name: string) => `test/integration/${name}.test.ts`;
  const TABLE = new Map([
    [file("a"), 20_000],
    [file("b"), 12_000],
    [file("c"), 56_000],
  ]);
  const weightOf = weigher(TABLE);
  const ran = (name: string, index: number, runtime: number, start: number) =>
    recordOf(jestResult(file(name), runtime, start), ROOT, "worker", shardOf({ shardIndex: index, shardCount: 2 }));
  // A file a hook threw in: Jest timed it, and it did not pass.
  const errored = (name: string, index: number, runtime: number, start: number) =>
    recordOf(
      { ...jestResult(file(name), runtime, start), testExecError: { message: "a hook threw" } },
      ROOT,
      "worker",
      shardOf({ shardIndex: index, shardCount: 2 }),
    );
  const RUN = [ran("a", 1, 60_000, 1_000), ran("b", 1, 36_000, 2_000), ran("c", 2, 84_000, 500), ran("d", 2, 30_000, 84_500)];
  const SHARDS = [
    {
      index: 1,
      files: 2,
      durationMs: 96_000,
      weightMs: 32_000,
      runnerSlowdown: 3,
      longest: { file: file("a"), durationMs: 60_000 },
      spanMs: 60_000,
    },
    {
      index: 2,
      files: 2,
      durationMs: 114_000,
      weightMs: 76_000,
      runnerSlowdown: 1.5,
      longest: { file: file("c"), durationMs: 84_000 },
      spanMs: 114_000,
    },
  ];

  test("gives each shard its files, their time and their weight, how slow its runner was, its longest file and its span", () => {
    expect(byShard(RUN, weightOf).shards).toEqual(SHARDS);
  });

  test("puts the shards in order, whatever order the records come in", () => {
    expect(byShard([...RUN].reverse(), weightOf).shards).toEqual(SHARDS);
  });

  test("counts in a shard only the files that passed, so one that errored early does not move its runner", () => {
    // Two files that weigh 10 s each. Counted, the one that errored after half
    // a second would be the shard's middle file, at a twentieth of its weight.
    const view = byShard([ran("p", 1, 10_000, 500), errored("q", 1, 500, 500)], () => 10_000);
    expect(view.shards).toEqual([
      {
        index: 1,
        files: 1,
        durationMs: 10_000,
        weightMs: 10_000,
        runnerSlowdown: 1,
        longest: { file: file("p"), durationMs: 10_000 },
        spanMs: 10_000,
      },
    ]);
    expect(view.slowest.map((slow) => slow.file)).toEqual([file("p")]);
    expect(renderByShard("worker", view, [])).toContain(
      "| 1 | 1 | 10.0 s | 10.0 s | 1.00 | 1.00 | test/integration/p.test.ts 10.0 s | 10.0 s |",
    );
  });

  test("has no row for a shard none of whose files passed, and the other shards and the estimate are as they are without it", () => {
    const shard1 = RUN.slice(0, 2);
    const view = byShard([...shard1, errored("c", 2, 400, 500), errored("d", 2, 300, 1_000)], weightOf);
    expect(view.shards.map((shard) => shard.index)).toEqual([1]);
    expect(view).toEqual(byShard(shard1, weightOf));
    expect(renderByShard("worker", view, [])).toContain(
      "Longest span at this run's slowest runner, estimated: 60.0 s (shard 1's span on shard 1's runner)",
    );
  });

  test("counts the files the weights are made from, by the one rule for what measures a file's time", () => {
    const shard = shardOf({ shardIndex: 1, shardCount: 2 });
    const failed = recordOf({ ...jestResult(file("b"), 700, 500), numFailingTests: 1 }, ROOT, "worker", shard);
    const skipped = recordOf({ ...jestResult(file("c"), 5, 500), numPassingTests: 0 }, ROOT, "worker", shard);
    const records = [
      ran("a", 1, 9_000, 500),
      failed,
      skipped,
      errored("d", 1, 500, 500),
      ...neverRan([file("e")], [], "worker", shard),
    ];
    expect(records.map((record) => record.outcome)).toEqual(["passed", "failed", "skipped", "errored", "never-ran"]);
    const made = weigh(
      records,
      records.map((record) => record.file),
    );
    expect([...made.keys()]).toEqual([file("a")]);
    expect(byShard(records, weightOf).slowest.map((slow) => slow.file)).toEqual([file("a")]);
  });

  test("leaves out of every row a file a job lost and one Jest built the result of", () => {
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

  test("has no shard for a run none of whose files passed", () => {
    const lost = neverRan([file("a")], [], "worker", shardOf(undefined));
    expect(byShard(lost, weightOf)).toEqual({ shards: [], slowest: [] });
    expect(renderByShard("worker", byShard(lost, weightOf), unweighed(lost, TABLE))).toEqual([]);
  });

  test("names its slowest files, slowest first, each with its weight and its shard", () => {
    expect(byShard(RUN, weightOf).slowest).toEqual([
      { file: file("c"), shardIndex: 2, durationMs: 84_000, weightMs: 56_000 },
      { file: file("a"), shardIndex: 1, durationMs: 60_000, weightMs: 20_000 },
      { file: file("b"), shardIndex: 1, durationMs: 36_000, weightMs: 12_000 },
      { file: file("d"), shardIndex: 2, durationMs: 30_000, weightMs: 20_000 },
    ]);
  });

  test("names ten slowest files of a run that holds more", () => {
    const twelve = Array.from({ length: 12 }, (_, n) => ran(`f${n}`, 1 + (n % 2), 1_000 * (n + 1), 500));
    expect(byShard(twelve, weightOf).slowest.map((slow) => slow.durationMs)).toEqual([
      12_000, 11_000, 10_000, 9_000, 8_000, 7_000, 6_000, 5_000, 4_000, 3_000,
    ]);
  });

  // Two shards of four files that weigh 10 s each, a shard's files started
  // together. Shard 1 takes 80 s for its 40 s of weight in both cases, and its
  // runner is what tells the two apart.
  describe("how slow a shard's runner was", () => {
    const table = (weights: readonly number[]) => new Map(weights.map((ms, n): [string, number] => [file(`g${n}`), ms]));
    const LEVEL = weigher(table(Array.from({ length: 8 }, () => 10_000)));
    const four = (index: number, first: number, runtimes: readonly number[]) =>
      runtimes.map((runtime, n) => ran(`g${first + n}`, index, runtime, 500));
    const UNMOVED = four(2, 4, [10_000, 10_000, 10_000, 10_000]);

    test("is not moved by one file that grew, so the shard's file time over weight stands above it", () => {
      const view = byShard([...four(1, 0, [10_000, 10_000, 10_000, 50_000]), ...UNMOVED], LEVEL);
      expect(view.shards.map((shard) => shard.runnerSlowdown)).toEqual([1, 1]);
      const lines = renderByShard("worker", view, []);
      expect(lines).toContain("| 1 | 4 | 80.0 s | 40.0 s | 2.00 | 1.00 | test/integration/g3.test.ts 50.0 s | 50.0 s |");
      expect(lines).toContain("| 2 | 4 | 40.0 s | 40.0 s | 1.00 | 1.00 | test/integration/g4.test.ts 10.0 s | 10.0 s |");
      // No runner was slow, so the estimate is the span shard 1 had.
      expect(lines).toContain(
        "Longest span at this run's slowest runner, estimated: 50.0 s (shard 1's span on shard 1's runner)",
      );
    });

    test("is every file's time over its weight where a slow runner slowed them alike, so the two ratios agree", () => {
      const view = byShard([...four(1, 0, [20_000, 20_000, 20_000, 20_000]), ...UNMOVED], LEVEL);
      expect(view.shards.map((shard) => shard.runnerSlowdown)).toEqual([2, 1]);
      const lines = renderByShard("worker", view, []);
      expect(lines).toContain("| 1 | 4 | 80.0 s | 40.0 s | 2.00 | 2.00 | test/integration/g0.test.ts 20.0 s | 20.0 s |");
      expect(lines).toContain("| 2 | 4 | 40.0 s | 40.0 s | 1.00 | 1.00 | test/integration/g4.test.ts 10.0 s | 10.0 s |");
    });

    test("is the lower of the two middle files of an even count, as the weight of a file the table does not hold is", () => {
      // Each file weighs 1 ms, so its time over its weight is its milliseconds,
      // and a table weighs four files at those same milliseconds.
      const times = [100, 4_000, 900, 90_000];
      const view = byShard(times.map((ms, n) => ran(`g${n}`, 1, ms, 500)), () => 1);
      expect(view.shards.map((shard) => shard.runnerSlowdown)).toEqual([900]);
      expect(weigher(table(times))(file("not-held"))).toBe(900);
    });
  });

  describe("the estimate of the longest span at the slowest runner", () => {
    test("is the span of the shard that is longest at the weights' speed, on the runner of the shard whose runner was slowest", () => {
      // Shard 2's 114 s span on a runner at one and a half is 76 s at the
      // weights' speed, longer than shard 1's 20 s, and shard 1's runner took
      // three times the weights.
      expect(atSlowestRunner(SHARDS)).toEqual({ spanMs: 228_000, spanOf: 2, runnerOf: 1 });
    });

    test("is the span a shard had, where the shard that is longest at the weights' speed also drew the slowest runner", () => {
      const [slow, fast] = SHARDS as [(typeof SHARDS)[number], (typeof SHARDS)[number]];
      const both = [{ ...fast, runnerSlowdown: 5, spanMs: 380_000 }, slow];
      expect(atSlowestRunner(both)).toEqual({ spanMs: 380_000, spanOf: 2, runnerOf: 2 });
    });

    test("is the longest span, where every runner was as slow as every other", () => {
      const level = [
        { ...SHARDS[0]!, runnerSlowdown: 2, spanMs: 41_000 },
        { ...SHARDS[1]!, runnerSlowdown: 2, spanMs: 58_000 },
      ];
      expect(atSlowestRunner(level).spanMs).toBe(58_000);
    });

    test("reads a shard whose file grew as a longer span, and not as a slower runner", () => {
      // Shard 1 took twice its weight on a runner as fast as the weights'.
      // Read as a runner twice as slow, shard 2's 30 s would be the longest
      // span and the estimate 60 s, which no runner this run drew makes.
      const grown = [
        { ...SHARDS[0]!, durationMs: 80_000, weightMs: 40_000, runnerSlowdown: 1, spanMs: 50_000 },
        { ...SHARDS[1]!, durationMs: 40_000, weightMs: 40_000, runnerSlowdown: 1, spanMs: 30_000 },
      ];
      expect(atSlowestRunner(grown)).toEqual({ spanMs: 50_000, spanOf: 1, runnerOf: 1 });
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
    test("is how to read it, a row a shard, the estimate of the longest span at the slowest runner, the slowest files and the files with no weight", () => {
      expect(renderByShard("worker", byShard(RUN, weightOf), unweighed(RUN, TABLE))).toEqual([
        "",
        "The worker run by shard, over the files that passed.",
        "- Runner is the middle of a shard's files' own time over weight, because a slow runner slows every file of its shard alike.",
        "- File time / weight standing well above Runner is a shard that holds more than its weight says, because a file grew or a heavy file has no weight.",
        "- Span is the first file's start to the last one's end, which is the job's time less its setup where every file of the shard passed.",
        "",
        "| Shard | Files | File time | Weight | File time / weight | Runner | Longest file | Span |",
        "|---:|---:|---:|---:|---:|---:|---|---:|",
        "| 1 | 2 | 96.0 s | 32.0 s | 3.00 | 3.00 | test/integration/a.test.ts 60.0 s | 60.0 s |",
        "| 2 | 2 | 114.0 s | 76.0 s | 1.50 | 1.50 | test/integration/c.test.ts 84.0 s | 114.0 s |",
        "",
        "Longest span at this run's slowest runner, estimated: 228.0 s (shard 2's span on shard 1's runner)",
        "",
        "Slowest files:",
        "- test/integration/c.test.ts: 84.0 s (weight 56.0 s, shard 2)",
        "- test/integration/a.test.ts: 60.0 s (weight 20.0 s, shard 1)",
        "- test/integration/b.test.ts: 36.0 s (weight 12.0 s, shard 1)",
        "- test/integration/d.test.ts: 30.0 s (weight 20.0 s, shard 2)",
        "",
        "Files with no weight in the table, each weighed as the table's middle file: 1",
        "- test/integration/d.test.ts",
      ]);
    });

    test("counts no file under the same heading where the table holds every file", () => {
      const held = RUN.slice(0, 3);
      expect(renderByShard("worker", byShard(held, weightOf), unweighed(held, TABLE)).at(-1)).toBe(
        "Files with no weight in the table, each weighed as the table's middle file: 0",
      );
    });
  });
});
