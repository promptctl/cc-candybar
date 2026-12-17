// [LAW:verifiable-goals] The worker tier's deal (scripts/lib/shard-weights.cjs):
// every file lands in exactly one shard, every job that computes the deal gets
// the same one, the shards come out level by weight, and a file the table does
// not hold is dealt like any other. This holds the function to that; the gate's
// report holds each run to it (scripts/test-report.mjs).

import {
  deal,
  parseWeights,
  serializeWeights,
  startOrder,
  weigh,
  weigher,
  weighing,
} from "../../scripts/lib/shard-weights.cjs";
import { drawInt, seededRng } from "../helpers/seeded-trees";

interface Entry {
  readonly file: string;
  readonly weight: number;
}

// Lists shaped like the tier: most files light, a few many times heavier, some
// weighing nothing, some weighing alike. Each is drawn from its own seed, so a
// failure names the same list on every run.
const LISTS = Array.from({ length: 40 }, (_, n) => {
  const rng = seededRng(n + 1);
  const size = drawInt(rng, 120);
  const entries: Entry[] = Array.from({ length: size }, (_, i) => ({
    file: `test/integration/${drawInt(rng, 1e9).toString(36)}-${i}.test.ts`,
    weight: [0, 500, drawInt(rng, 5_000), drawInt(rng, 160_000)][drawInt(rng, 4)]!,
  }));
  return { entries, shardCount: 1 + drawInt(rng, 12) };
});

const filesOf = (shards: readonly (readonly Entry[])[]) => shards.map((shard) => shard.map((entry) => entry.file));
const weightOfShard = (shard: readonly Entry[]) => shard.reduce((sum, entry) => sum + entry.weight, 0);

describe("the deal", () => {
  test("the lists it is held to are not empty ones", () => {
    expect(LISTS.reduce((files, { entries }) => files + entries.length, 0)).toBeGreaterThan(1_500);
    expect(LISTS.filter(({ entries, shardCount }) => entries.length > shardCount && shardCount > 1).length).toBeGreaterThan(25);
  });

  test("puts every file in exactly one shard, whatever the weights and the count", () => {
    for (const { entries, shardCount } of LISTS) {
      const shards = deal(entries, shardCount);
      expect(shards).toHaveLength(shardCount);
      expect(filesOf(shards).flat().sort()).toEqual(entries.map((entry) => entry.file).sort());
    }
  });

  test("is the same deal whatever order the files are listed in", () => {
    for (const { entries, shardCount } of LISTS) {
      const rng = seededRng(entries.length + 7);
      const shuffled = entries
        .map((entry) => ({ entry, at: rng() }))
        .sort((a, b) => a.at - b.at)
        .map(({ entry }) => entry);
      expect(filesOf(deal(shuffled, shardCount))).toEqual(filesOf(deal(entries, shardCount)));
      expect(filesOf(deal([...entries].reverse(), shardCount))).toEqual(filesOf(deal(entries, shardCount)));
    }
  });

  test("leaves no shard heavier than another by more than its own lightest file", () => {
    for (const { entries, shardCount } of LISTS) {
      const shards = deal(entries, shardCount).filter((shard) => shard.length > 0);
      const all = deal(entries, shardCount).map(weightOfShard);
      for (const shard of shards) {
        const lightest = Math.min(...shard.map((entry) => entry.weight));
        expect(weightOfShard(shard) - Math.min(...all)).toBeLessThanOrEqual(lightest);
      }
    }
  });

  test("levels a list that equal counts leave lopsided", () => {
    // One file as heavy as the other nine together: five files a shard would
    // be 130 against 50.
    const heavy = { file: "heavy", weight: 90 };
    const light = Array.from({ length: 9 }, (_, i) => ({ file: `light-${i}`, weight: 10 }));
    const shards = deal([...light, heavy], 2);
    expect(shards.map(weightOfShard)).toEqual([90, 90]);
    expect(shards.map((shard) => shard.length)).toEqual([1, 9]);
  });

  test("spreads files that weigh the same by count, files that weigh nothing included", () => {
    const tied = (weight: number) => Array.from({ length: 10 }, (_, i) => ({ file: `f${i}`, weight }));
    expect(deal(tied(0), 4).map((shard) => shard.length)).toEqual([3, 3, 2, 2]);
    expect(deal(tied(7), 4).map((shard) => shard.length)).toEqual([3, 3, 2, 2]);
  });

  test("hands back the entries it was given, each shard's heaviest first", () => {
    const entries = [
      { file: "b", weight: 5, tag: "second" },
      { file: "a", weight: 9, tag: "first" },
      { file: "c", weight: 1, tag: "third" },
    ];
    const [only] = deal(entries, 1);
    expect(only).toEqual([entries[1], entries[0], entries[2]]);
    expect(only![0]).toBe(entries[1]);
  });
});

// The order it is handed is Jest's, which the sequencer's `sort` states
// (test/weighted-sequencer.cjs). A timed file's weight is in every list here,
// lighter or heavier than its neighbours, to show it moves nothing.
describe("the order a job starts its files in", () => {
  const timed = (file: string, weight: number) => ({ file, weight, inTable: true, timed: true });
  const untimed = (file: string, weight: number) => ({ file, weight, inTable: true, timed: false });
  const notInTable = (entry: ReturnType<typeof untimed>) => ({ ...entry, inTable: false });
  const files = (entries: readonly Entry[]) => entries.map((entry) => entry.file);
  // A stand-in for the weight the deal gives a file the table does not hold. It
  // is no table's middle: these lists are handed to the order with no table.
  const MIDDLE = 2_400;

  test("with no file timed is heaviest first, and by path where two weigh the same", () => {
    const handed = [untimed("c", 5), untimed("b", 90), untimed("d", 5), untimed("a", 5), untimed("e", 400)];
    expect(files(startOrder(handed))).toEqual(["e", "b", "a", "c", "d"]);
  });

  test("with every file timed is the order it was handed", () => {
    // Neither heaviest first nor by path, so a sort by either would move a file.
    const handed = [timed("m", 5), timed("z", 90_000), timed("a", 700), timed("k", 700)];
    expect(files(startOrder(handed))).toEqual(["m", "z", "a", "k"]);
  });

  test("leaves each timed file in its place and puts the untimed heaviest first in theirs", () => {
    const handed = [
      timed("failed-last-time", 1),
      untimed("light", 10),
      timed("slow-here", 50),
      untimed("heavy", 90_000),
      untimed("middle-b", 4_000),
      timed("quick-here", 80_000),
      untimed("middle-a", 4_000),
    ];
    expect(files(startOrder(handed))).toEqual([
      "failed-last-time",
      "heavy",
      "slow-here",
      "middle-a",
      "middle-b",
      "quick-here",
      "light",
    ]);
  });

  test("with no file timed starts the files the table does not hold first, in the order handed, then the rest heaviest first", () => {
    // One file the table holds is lighter than the stand-in weight and one is
    // far heavier, so no order by the one number starts the others first.
    const handed = [
      untimed("light", 100),
      notInTable(untimed("new-b", MIDDLE)),
      untimed("heavy", 90_000),
      untimed("at-the-middle", MIDDLE),
      notInTable(untimed("new-a", MIDDLE)),
    ];
    expect(files(startOrder(handed))).toEqual(["new-b", "new-a", "heavy", "at-the-middle", "light"]);
  });

  test("leaves each timed file in its place, and fills the untimed places with the files the table does not hold as handed and then the rest heaviest first", () => {
    const handed = [
      timed("failed-last-time", 1),
      untimed("light", 10),
      notInTable(untimed("new-b", MIDDLE)),
      timed("slow-here", 50),
      untimed("heavy", 90_000),
      notInTable(timed("new-and-timed", MIDDLE)),
      untimed("at-the-middle", MIDDLE),
      timed("quick-here", 80_000),
      notInTable(untimed("new-a", MIDDLE)),
    ];
    expect(files(startOrder(handed))).toEqual([
      "failed-last-time",
      "new-b",
      "new-a",
      "slow-here",
      "heavy",
      "new-and-timed",
      "at-the-middle",
      "quick-here",
      "light",
    ]);
  });

  test("starts the files the table does not hold in the order handed, whatever path and weight each has", () => {
    // Handed neither by path nor by weight, either way up.
    const handed = [
      notInTable(untimed("new-b", 5)),
      untimed("held", 7),
      notInTable(untimed("new-c", 90_000)),
      notInTable(untimed("new-a", 1)),
    ];
    expect(files(startOrder(handed))).toEqual(["new-b", "new-c", "new-a", "held"]);
  });

  test("hands back the entries it was given", () => {
    const handed = [untimed("b", 1), untimed("a", 2), timed("t", 0)];
    const ordered = startOrder(handed);
    expect(ordered).toHaveLength(3);
    expect(ordered[0]).toBe(handed[1]);
    expect(ordered[1]).toBe(handed[0]);
    expect(ordered[2]).toBe(handed[2]);
  });
});

describe("a file's weight", () => {
  const weights = new Map([
    ["test/a.test.ts", 100],
    ["test/b.test.ts", 4_000],
    ["test/c.test.ts", 900],
    ["test/d.test.ts", 90_000],
  ]);

  test("is the table's for a file the table holds", () => {
    const weightOf = weigher(weights);
    expect(weightOf("test/d.test.ts")).toBe(90_000);
    expect(weightOf("test/a.test.ts")).toBe(100);
  });

  test("is the table's middle weight for a file it does not hold, so a heavy tail does not set it", () => {
    expect(weigher(weights)("test/new.test.ts")).toBe(900);
    expect(weigher(new Map([["test/a.test.ts", 100]]))("test/new.test.ts")).toBe(100);
  });

  test("comes with whether the table holds the file: the table's weight and held, or its middle weight and not held", () => {
    const weighingOf = weighing(weights);
    expect(weighingOf("test/d.test.ts")).toEqual({ weight: 90_000, inTable: true });
    expect(weighingOf("test/new.test.ts")).toEqual({ weight: 900, inTable: false });
  });

  test("a file the table does not hold is dealt like any other", () => {
    const weightOf = weigher(weights);
    const files = [...weights.keys(), "test/new-1.test.ts", "test/new-2.test.ts"];
    const shards = deal(files.map((file) => ({ file, weight: weightOf(file) })), 3);
    expect(filesOf(shards).flat().sort()).toEqual([...files].sort());
  });

  test("files the table does not hold go to the shards its middle weight puts them in, and an entry saying so moves none", () => {
    const table = new Map([
      ["h", 10_000],
      ["l1", 1_000],
      ["l2", 1_000],
      ["m1", 3_000],
      ["m2", 3_000],
    ]);
    const weighingOf = weighing(table);
    // As the sequencer hands them: a weight to deal by, and apart from it
    // whether the table holds the file.
    const entries = [...table.keys(), "n1", "n2"].map((file) => ({ file, ...weighingOf(file) }));
    // Level at 12 000 a shard. Dealt as the table's heaviest, n2 would join h;
    // dealt as its lightest, both would end the second shard behind l1 and l2.
    expect(filesOf(deal(entries, 2))).toEqual([
      ["h", "l1", "l2"],
      ["m1", "m2", "n1", "n2"],
    ]);
  });

  test("with an empty table every file weighs alike, and the deal is by count", () => {
    const weightOf = weigher(new Map());
    const files = Array.from({ length: 9 }, (_, i) => `test/f${i}.test.ts`);
    expect(new Set(files.map(weightOf)).size).toBe(1);
    expect(deal(files.map((file) => ({ file, weight: weightOf(file) })), 4).map((shard) => shard.length)).toEqual([
      3, 2, 2, 2,
    ]);
  });
});

describe("weights from the records of several runs", () => {
  const record = (file: string, outcome: "passed" | "failed" | "errored", durationMs: number) => ({
    file,
    layer: "integration",
    run: "worker",
    count: 1,
    durationMs,
    startedAt: 0,
    endedAt: durationMs,
    outcome,
    cases: [],
  });
  const TIER = ["test/a.test.ts", "test/b.test.ts", "test/c.test.ts"];

  test("a file weighs the least a passed run of it took", () => {
    const weights = weigh(
      [record("test/a.test.ts", "passed", 9_000), record("test/a.test.ts", "passed", 5_000), record("test/a.test.ts", "passed", 8_800)],
      TIER,
    );
    expect([...weights]).toEqual([["test/a.test.ts", 5_000]]);
  });

  test("a run of a file that did not pass is no measure of it", () => {
    const weights = weigh(
      [
        record("test/a.test.ts", "failed", 40),
        record("test/a.test.ts", "passed", 7_000),
        record("test/b.test.ts", "errored", 3),
        { file: "test/c.test.ts", outcome: "never-ran" as const },
      ],
      TIER,
    );
    expect([...weights]).toEqual([["test/a.test.ts", 7_000]]);
  });

  test("a record of a file the tier no longer holds is left out", () => {
    expect([...weigh([record("test/gone.test.ts", "passed", 1_000)], TIER)]).toEqual([]);
  });
});

describe("the committed table", () => {
  test("is written one file a line in the order of their paths, and reads back as it was", () => {
    const weights = new Map([
      ["test/integration/b.test.ts", 2],
      ["test/contract/z.test.ts", 3],
      ["test/integration/a.test.ts", 1],
    ]);
    const text = serializeWeights(weights);
    expect(text).toBe(
      '{\n  "test/contract/z.test.ts": 3,\n  "test/integration/a.test.ts": 1,\n  "test/integration/b.test.ts": 2\n}\n',
    );
    expect(new Map(parseWeights(text))).toEqual(weights);
  });

  test.each([
    ["a weight that is not a number", '{ "test/a.test.ts": "90" }'],
    ["a weight that is a fraction", '{ "test/a.test.ts": 1.5 }'],
    ["a weight below nothing", '{ "test/a.test.ts": -1 }'],
    ["a weight of nothing", '{ "test/a.test.ts": 0 }'],
    ["a weight that is missing", '{ "test/a.test.ts": null }'],
  ])("refuses %s, naming the file", (_what, text) => {
    expect(() => parseWeights(text)).toThrow(/test\/a\.test\.ts weighs .* not a positive whole number of milliseconds/);
  });

  test.each([["a list", "[]"], ["a number", "3"], ["nothing", "null"]])("refuses %s for a table", (_what, text) => {
    expect(() => parseWeights(text)).toThrow("the weights are not an object of files and their milliseconds");
  });
});
