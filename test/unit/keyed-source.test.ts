import {
  RefreshLedger,
  REFRESH_TRIGGERS,
} from "../../src/utils/refresh-ledger";
import {
  KeyedSource,
  NO_WATCH,
  type KeyedSourceSpec,
} from "../../src/utils/keyed-source";
import { References } from "../../src/utils/references";
import { failed, ok, type Outcome } from "../../src/utils/outcome";
import { laneOutcome } from "../helpers/answered";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { heldClock } from "../helpers/held-clock";

// [LAW:behavior-not-structure] The contract of a keyed source, through its
// read, its changes and its supersede alone: a read takes the stored value
// and waits only on a key never read; a key is read again on its period only
// while a home references it, or with no period when a reference returns to it; a change
// during a read queues one re-read; a supersede abandons the read in flight
// and holds back every trigger until it resumes, so no reader is answered with
// the reading from before it.

type Line = { level: string; msg: string };

// A read the test answers by hand: each call is queued until `answer`.
function fakeRead() {
  const calls: Array<{
    key: string;
    signal: AbortSignal;
    resolve: (o: Outcome<string>) => void;
  }> = [];
  return {
    calls,
    read: (key: string, signal: AbortSignal): Promise<Outcome<string>> =>
      new Promise((resolve) => calls.push({ key, signal, resolve })),
    answer(i: number, outcome: Outcome<string>): void {
      calls[i]!.resolve(outcome);
    },
  };
}

const EVERY = { okMs: 1_000, failedMs: 100 };

function sourceOf(
  read: (key: string, signal: AbortSignal) => Promise<Outcome<string>>,
  opts: {
    maxEntries?: number;
    lines?: Line[];
    clock?: KeyedSourceSpec<string, string>["clock"];
  } = {},
) {
  return new KeyedSource<string, string>({
    name: "fake",
    scope: "pane",
    keyOf: (k) => k,
    fields: (k) => `key=${k}`,
    read,
    every: () => EVERY,
    watch: NO_WATCH,
    maxEntries: opts.maxEntries ?? 64,
    lines: REFRESH_TRIGGERS,
    ledger: new RefreshLedger((level, msg) => opts.lines?.push({ level, msg })),
    clock: opts.clock ?? systemTimekeeper,
  });
}

const settled = (): Promise<void> => jest.advanceTimersByTimeAsync(0);

let source: KeyedSource<string, string> | undefined;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  source?.close();
  source = undefined;
  jest.useRealTimers();
});

describe("KeyedSource", () => {
  test("a first read waits on the read; every later one takes the stored value", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    const second = laneOutcome(source.declare(references, "a"), "the answer for key a");
    expect(f.calls).toHaveLength(1);
    f.answer(0, ok("A"));
    expect(await first).toEqual(ok("A"));
    expect(await second).toEqual(ok("A"));
    expect(await laneOutcome(source.declare(references, "a"), "the answer for key a")).toEqual(ok("A"));
    expect(f.calls).toHaveLength(1);
  });

  test("a referenced key is read again on its period, measured from the read that landed", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    await jest.advanceTimersByTimeAsync(400);
    f.answer(0, ok("A"));
    await first;
    await jest.advanceTimersByTimeAsync(EVERY.okMs - 1);
    expect(f.calls).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(f.calls).toHaveLength(2);
    // The stored value stands while the period's read is out.
    expect(await laneOutcome(source.declare(references, "a"), "the answer for key a")).toEqual(ok("A"));
    f.answer(1, ok("B"));
    await settled();
    expect(await laneOutcome(source.declare(references, "a"), "the answer for key a")).toEqual(ok("B"));
  });

  test("a failed read is retried on the failed period", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, failed("down", "read"));
    expect(await first).toEqual(failed("down", "read"));
    await jest.advanceTimersByTimeAsync(EVERY.failedMs);
    expect(f.calls).toHaveLength(2);
  });

  test("a key nobody references is not read on its period, and resumes at once when referenced again late", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, ok("A"));
    await first;
    references.declare(() => {});
    await jest.advanceTimersByTimeAsync(EVERY.okMs * 5);
    expect(f.calls).toHaveLength(1);
    // The next read reads the stored value and reacquires its reference; the period,
    // long overdue, reads at once.
    expect(await laneOutcome(source.declare(references, "a"), "the answer for key a")).toEqual(ok("A"));
    await settled();
    expect(f.calls).toHaveLength(2);
  });

  test("a change heard while nobody references a key is read at once when referenced again, not on its period", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, ok("before"));
    await first;
    references.declare(() => {});
    await jest.advanceTimersByTimeAsync(EVERY.okMs / 2);
    // Written while nobody referenced it: the change reads nothing yet.
    source.changed(() => true);
    expect(f.calls).toHaveLength(1);
    // The period is not due, but the change is owed: the reference's return
    // reads it, drawing the kept value meanwhile.
    const lane = source.declare(references, "a");
    expect(f.calls).toHaveLength(2);
    expect(lane.current()).toEqual(ok("before"));
    f.answer(1, ok("written"));
    await settled();
    expect(lane.current()).toEqual(ok("written"));
    expect(source.stats().refreshes).toMatchObject({ first: 1, change: 1 });
  });

  test("two homes referencing one key: the period runs until the last releases it", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const a = new References();
    const b = new References();
    const first = laneOutcome(source.declare(a, "k"), "the answer for key k");
    void laneOutcome(source.declare(b, "k"), "the answer for key k");
    f.answer(0, ok("K"));
    await first;
    a.declare(() => {});
    await jest.advanceTimersByTimeAsync(EVERY.okMs);
    expect(f.calls).toHaveLength(2);
    f.answer(1, ok("K"));
    await settled();
    b.declare(() => {});
    await jest.advanceTimersByTimeAsync(EVERY.okMs * 3);
    expect(f.calls).toHaveLength(2);
    expect(source.stats().referenced).toBe(0);
  });

  test("a supersede abandons the read in flight: its waiter is answered by the read its resume starts", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const waiting = laneOutcome(source.declare(references, "a"), "the answer for key a");
    const resume = source.supersede("a");
    expect(f.calls).toHaveLength(1);
    // The read from before the supersede lands first and is never stored.
    f.answer(0, ok("before"));
    await settled();
    resume();
    expect(f.calls).toHaveLength(2);
    f.answer(1, ok("after"));
    expect(await waiting).toEqual(ok("after"));
    expect(await laneOutcome(source.declare(references, "a"), "the answer for key a")).toEqual(ok("after"));
  });

  // The abandoned read was told to stop (its signal), so what it answers is
  // the owner's doing: an event of its own, never a refresh or a failure the
  // source met, and nothing stores it.
  test("a read a supersede abandoned is its own event, not a refresh and not a failure", async () => {
    const lines: Line[] = [];
    const f = fakeRead();
    source = sourceOf(f.read, { lines });
    const waiting = laneOutcome(source.declare(new References(), "a"), "the answer for key a");
    const resume = source.supersede("a");
    expect(f.calls[0]!.signal.aborted).toBe(true);
    f.answer(0, failed("layer changed under it", "read"));
    await settled();
    resume();
    expect(f.calls[1]!.signal.aborted).toBe(false);
    f.answer(1, ok("after"));
    expect(await waiting).toEqual(ok("after"));
    expect(lines.map((l) => `${l.level} ${l.msg}`)).toEqual([
      expect.stringMatching(
        /^info fake refresh key=a sharedBy=\d+ by=first abandoned took=\d+ms$/,
      ),
      expect.stringMatching(
        /^info fake refresh key=a sharedBy=\d+ by=supersede outcome=ok took=\d+ms$/,
      ),
    ]);
    expect(source.stats()).toMatchObject({
      refreshes: { first: 0, period: 0, change: 0, supersede: 1 },
      failures: 0,
      abandoned: 1,
    });
  });

  test("a supersede of a stored value: pending, until the read its resume starts", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, ok("before"));
    await first;
    const resume = source.supersede("a");
    expect(source.declare(references, "a").current()).toMatchObject({ kind: "pending" });
    resume();
    const next = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(1, ok("after"));
    expect(await next).toEqual(ok("after"));
    expect(source.stats().refreshes).toEqual({
      first: 1,
      period: 0,
      change: 0,
      supersede: 1,
    });
  });

  test("a key's first read is pending", () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    expect(source.declare(new References(), "a").current()).toMatchObject({ kind: "pending" });
  });

  test("a supersede holds back every trigger of its key until it resumes", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, ok("A"));
    await first;
    const resume = source.supersede("a");
    // Its period comes due, and the world changes: neither reads.
    await jest.advanceTimersByTimeAsync(EVERY.okMs * 3);
    source.changed(() => true);
    expect(f.calls).toHaveLength(1);
    resume();
    expect(f.calls).toHaveLength(2);
    f.answer(1, ok("B"));
    await settled();
    expect(source.declare(references, "a").current()).toEqual(ok("B"));
  });

  test("two overlapping supersedes need both resumes, and the last starts one read", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, ok("A"));
    await first;
    const one = source.supersede("a");
    const two = source.supersede("a");
    one();
    one();
    expect(f.calls).toHaveLength(1);
    expect(source.declare(references, "a").current()).toMatchObject({ kind: "pending" });
    two();
    expect(f.calls).toHaveLength(2);
  });

  test("a period tick while a supersede's read is out shares it", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, ok("A"));
    await first;
    await jest.advanceTimersByTimeAsync(EVERY.okMs - 1);
    source.supersede("a")();
    await jest.advanceTimersByTimeAsync(1);
    expect(f.calls).toHaveLength(2);
  });

  test("a key never read: a supersede holds its first read until it resumes", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const resume = source.supersede("a");
    const waiting = laneOutcome(source.declare(new References(), "a"), "the answer for key a");
    expect(f.calls).toHaveLength(0);
    resume();
    expect(f.calls).toHaveLength(1);
    f.answer(0, ok("A"));
    expect(await waiting).toEqual(ok("A"));
  });

  test("a change while a read is out queues exactly one re-read, which lands last", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    source.changed(() => true);
    source.changed(() => true);
    source.changed(() => true);
    expect(f.calls).toHaveLength(1);
    f.answer(0, ok("old"));
    expect(await first).toEqual(ok("old"));
    expect(f.calls).toHaveLength(2);
    // The value stands while the re-read is out.
    expect(source.declare(references, "a").current()).toEqual(ok("old"));
    f.answer(1, ok("new"));
    await settled();
    expect(f.calls).toHaveLength(2);
    expect(source.declare(references, "a").current()).toEqual(ok("new"));
    expect(source.stats().refreshes).toMatchObject({ first: 1, change: 1 });
  });

  test("a change reads only the referenced entries it names", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const loose = new References();
    void laneOutcome(source.declare(references, "a"), "the answer for key a");
    void laneOutcome(source.declare(references, "b"), "the answer for key b");
    void laneOutcome(source.declare(loose, "c"), "the answer for key c");
    loose.declare(() => {});
    f.answer(0, ok("A"));
    f.answer(1, ok("B"));
    f.answer(2, ok("C"));
    await settled();
    source.changed((k) => k !== "b");
    expect(f.calls.map((c) => c.key)).toEqual(["a", "b", "c", "a"]);
  });

  describe("with no period", () => {
    const noPeriod = (
      read: (key: string, signal: AbortSignal) => Promise<Outcome<string>>,
    ) =>
      new KeyedSource<string, string>({
        name: "fake",
        scope: "pane",
        keyOf: (k) => k,
        fields: (k) => `key=${k}`,
        read,
        every: () => null,
        watch: NO_WATCH,
        maxEntries: 64,
        lines: REFRESH_TRIGGERS,
        ledger: new RefreshLedger(),
        clock: systemTimekeeper,
      });

    test("a referenced entry is read only on a change, never on a clock", async () => {
      const f = fakeRead();
      const s = noPeriod(f.read);
      source = s;
      const first = laneOutcome(s.declare(new References(), "a"), "the answer for key a");
      f.answer(0, ok("A"));
      await first;
      await jest.advanceTimersByTimeAsync(EVERY.okMs * 100);
      expect(f.calls).toHaveLength(1);
    });

    test("reference, release, change, reference again: the reference's return re-reads, drawing the kept value meanwhile", async () => {
      const f = fakeRead();
      const s = noPeriod(f.read);
      source = s;
      const references = new References();
      const first = laneOutcome(s.declare(references, "a"), "the answer for key a");
      f.answer(0, ok("before"));
      await first;
      references.declare(() => {});
      // Written while nobody referenced it: the change reads nothing.
      s.changed(() => true);
      expect(f.calls).toHaveLength(1);
      const lane = s.declare(references, "a");
      expect(f.calls).toHaveLength(2);
      expect(lane.current()).toEqual(ok("before"));
      f.answer(1, ok("written"));
      await settled();
      expect(lane.current()).toEqual(ok("written"));
      expect(s.stats().refreshes).toMatchObject({ first: 1, change: 1 });
    });

    test("a second reader of a referenced entry reads nothing", async () => {
      const f = fakeRead();
      const s = noPeriod(f.read);
      source = s;
      const first = laneOutcome(s.declare(new References(), "a"), "the answer for key a");
      f.answer(0, ok("A"));
      await first;
      s.declare(new References(), "a");
      expect(f.calls).toHaveLength(1);
    });
  });

  test("the LRU evicts only keys nobody references", async () => {
    const f = fakeRead();
    source = sourceOf(f.read, { maxEntries: 1 });
    const reference = new References();
    const loose = new References();
    void laneOutcome(source.declare(reference, "kept"), "the answer for key kept");
    void laneOutcome(source.declare(loose, "a"), "the answer for key a");
    loose.declare(() => {});
    void laneOutcome(source.declare(loose, "b"), "the answer for key b");
    // "kept" is referenced, so the bound falls on "a": two entries, one referenced.
    expect(source.stats()).toMatchObject({ entries: 2, referenced: 2 });
    loose.declare(() => {});
    void laneOutcome(source.declare(new References(), "c"), "the answer for key c");
    expect(source.stats().entries).toBe(2);
    // "kept" is still the stored entry: read again, it asks nothing.
    const reads = f.calls.length;
    void laneOutcome(source.declare(reference, "kept"), "the answer for key kept");
    expect(f.calls).toHaveLength(reads);
  });

  test("supersedes of keys nobody references stay within the bound once they resume, and none is dropped mid-move", () => {
    const f = fakeRead();
    source = sourceOf(f.read, { maxEntries: 1 });
    const moving = source.supersede("a");
    // "a" is mid-move, so it is kept past the bound.
    const resumes = ["b", "c"].map((k) => source!.supersede(k));
    expect(source.stats().entries).toBe(3);
    moving();
    for (const resume of resumes) resume();
    source.supersede("d")();
    expect(source.stats().entries).toBe(1);
  });

  test("a waiter on a key the LRU drops is answered, never left waiting", async () => {
    const f = fakeRead();
    source = sourceOf(f.read, { maxEntries: 0 });
    const references = new References();
    const waiting = laneOutcome(source.declare(references, "a"), "the answer for key a");
    references.declare(() => {});
    void laneOutcome(source.declare(new References(), "b"), "the answer for key b");
    expect(await waiting).toEqual(failed("fake entry dropped", "read"));
  });

  test("each refresh is logged once, a failed one at warn; reads of it log nothing", async () => {
    const lines: Line[] = [];
    const f = fakeRead();
    source = sourceOf(f.read, { lines });
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, failed("no server", "read"));
    await first;
    await laneOutcome(source.declare(references, "a"), "the answer for key a");
    await laneOutcome(source.declare(references, "a"), "the answer for key a");
    expect(lines).toEqual([
      {
        level: "warn",
        msg: expect.stringMatching(
          /^fake refresh key=a sharedBy=\d+ by=first outcome=failed reason="no server" took=\d+ms$/,
        ),
      },
    ]);
    expect(source.stats().failures).toBe(1);
  });

  test("a read that throws is the refresh's failure, and the key is still visited on its period", async () => {
    const lines: Line[] = [];
    let calls = 0;
    source = sourceOf(
      () => {
        calls++;
        throw new Error("boom");
      },
      { lines },
    );
    const references = new References();
    const out = await laneOutcome(source.declare(references, "a"), "the answer for key a");
    expect(out).toEqual(failed("read threw: Error: boom", "read"));
    await jest.advanceTimersByTimeAsync(EVERY.failedMs);
    expect(calls).toBe(2);
    expect(lines[0]).toMatchObject({ level: "warn" });
  });

  test("a declaration into a closed home throws, for the session's declaration to report", () => {
    const f = fakeRead();
    const closing = sourceOf(f.read);
    source = closing;
    const references = new References();
    references.close();
    expect(() => closing.declare(references, "a")).toThrow(
      "reference taken after close: fake:a",
    );
  });

  test("close ends every period", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    const references = new References();
    const first = laneOutcome(source.declare(references, "a"), "the answer for key a");
    f.answer(0, ok("A"));
    await first;
    source.close();
    await jest.advanceTimersByTimeAsync(EVERY.okMs * 5);
    expect(f.calls).toHaveLength(1);
  });

  test("a declaration after close is answered as closed: it reads nothing and arms no period", async () => {
    const f = fakeRead();
    source = sourceOf(f.read);
    source.close();
    const lane = source.declare(new References(), "a");
    expect(lane.current()).toEqual(failed("fake closed", "read"));
    source.supersede("a")();
    await jest.advanceTimersByTimeAsync(EVERY.okMs * 5);
    expect(f.calls).toHaveLength(0);
    expect(source.stats()).toMatchObject({ entries: 0, referenced: 0 });
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe("KeyedSource's read time", () => {
  test("is the monotonic span, so a wall step during the read does not change it", async () => {
    const held = heldClock(new Date("2026-01-01T00:00:00Z"));
    let step = 0;
    const clock = { ...held, now: () => held.now() + step };
    const lines: Line[] = [];
    const f = fakeRead();
    source = sourceOf(f.read, { lines, clock });
    const read = laneOutcome(source.declare(new References(), "a"), "the answer for key a");
    held.burn(250);
    step = -3_600_000;
    f.answer(0, ok("A"));
    await read;
    expect(lines.map((l) => l.msg)).toContainEqual(
      expect.stringMatching(/ by=first outcome=ok took=250ms$/),
    );
  });
});
