import {
  DEFAULT_RSS_LIMIT_MB,
  HEAP_CAP_OVER_RSS,
  RSS_LIMIT_ENV,
  memoryLimitMb,
  heapCapMb,
  parseWorkerHeapMb,
} from "../../../src/daemon/limits";

// [LAW:one-source-of-truth] These vector tables are the SAME tables
// rust-client/src/launch.rs runs against heap_cap_mb — one grammar, pinned
// from both sides. scripts/check-protocol.mjs diffs the two ACCEPT and the two
// REJECT lists, so adding a vector on one side without the other fails the
// build.
const ACCEPT: Array<[string, number]> = [
  ["1024", 1024],
  ["007", 7],
];
const REJECT = [
  "",
  " ",
  " 300 ",
  "0",
  "-5",
  "+10",
  "abc",
  "1.5",
  "512MB",
  "1_000",
  "١٢",
  "9007199254740992", // 2^53: past the safe-integer range
  "99999999999999999999",
];

describe("memoryLimitMb / heapCapMb (the memory-budget grammar)", () => {
  const env = (v: string | undefined): NodeJS.ProcessEnv =>
    v === undefined ? {} : { [RSS_LIMIT_ENV]: v };

  test("absent → the default; the cap is HEAP_CAP_OVER_RSS × the budget", async () => {
    expect(memoryLimitMb(env(undefined))).toBe(DEFAULT_RSS_LIMIT_MB);
    expect(heapCapMb(env(undefined))).toBe(
      DEFAULT_RSS_LIMIT_MB * HEAP_CAP_OVER_RSS,
    );
  });

  test.each(ACCEPT)("accepts %j as %i MB", (raw, mb) => {
    expect(memoryLimitMb(env(raw))).toBe(mb);
    expect(heapCapMb(env(raw))).toBe(mb * HEAP_CAP_OVER_RSS);
  });

  test("the parse worker's cap is a quarter of the budget, never less than an isolate starts in", () => {
    expect(parseWorkerHeapMb(env(undefined))).toBe(DEFAULT_RSS_LIMIT_MB / 4);
    expect(parseWorkerHeapMb(env("2"))).toBe(64);
    expect(parseWorkerHeapMb(env("400"))).toBe(100);
  });

  test.each(REJECT)("rejects %j loudly rather than defaulting", (raw) => {
    expect(() => memoryLimitMb(env(raw))).toThrow(RSS_LIMIT_ENV);
    expect(() => heapCapMb(env(raw))).toThrow(RSS_LIMIT_ENV);
  });
});
