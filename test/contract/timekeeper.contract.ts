import { sleep, timeoutSignal, type Timekeeper } from "../../src/time";

// What a test of a Timekeeper moves time with: the held clock advances by hand,
// the real one waits. Each case ends by calling it, so the same assertions run
// on both.
export interface Subject {
  readonly clock: Timekeeper;
  // Drive the held clock far enough to deliver an expected callback. Real
  // time advances on its own. Both subjects await the callback itself.
  readonly advance?: (ms: number) => void;
  readonly settle: (ms: number) => Promise<void>;
}

// [LAW:one-source-of-truth] What a Timekeeper promises, stated once. The held
// clock (test/contract/unit/held-clock.test.ts) and the real one
// (test/contract/system-timekeeper.test.ts) both run it, so a case that
// passes on the fake passes on the machine: the fake has earned the trust a
// unit test puts in it. Real time forbids exact figures, so a case asserts an
// order or a lower bound, never a duration.
export function timekeeperContract(
  name: string,
  make: () => Subject,
  longSpan: () => Subject & { restore?: () => void } = make,
): void {
  describe(`${name} is a Timekeeper`, () => {
    test("multi-week timers respect their full deadline and cancel the currently armed wait", async () => {
      const { clock, settle, restore } = longSpan();
      const period = 600 * 60 * 60 * 1000;
      const once = jest.fn();
      const cancelled = jest.fn();
      let repeats = 0;
      const clearOnce = clock.after("long cache", period, once);
      const clearOther = clock.after("released cache", period, cancelled);
      const stop = clock.every("long interval", period, () => {
        if (++repeats === 2) stop();
      });
      try {
        await settle(period - 1);
        expect(once).not.toHaveBeenCalled();
        expect(repeats).toBe(0);
        clearOther();
        await settle(1);
        expect(once).toHaveBeenCalledTimes(1);
        expect(repeats).toBe(1);
        await settle(2 * period);
        expect(once).toHaveBeenCalledTimes(1);
        expect(cancelled).not.toHaveBeenCalled();
        expect(repeats).toBe(2);
      } finally {
        clearOnce();
        clearOther();
        stop();
        restore?.();
      }
    });

    test.each([NaN, Infinity, -Infinity])("refuses a non-finite delay (%s) at the call site", (ms) => {
      const { clock } = make();
      for (const schedule of [clock.after, clock.every])
        expect(() => schedule("source refresh", ms, jest.fn())).toThrow(/source refresh.*finite/);
    });

    test("timers run in the order of their delays", async () => {
      const { clock, settle } = make();
      const ran: string[] = [];
      clock.after("test task", 60, () => ran.push("late"));
      clock.after("test task", 20, () => ran.push("early"));
      await settle(150);
      expect(ran).toEqual(["early", "late"]);
    });

    test("a timer runs once, and not on the turn that set it", async () => {
      const { clock, settle } = make();
      let runs = 0;
      clock.after("test task", 0, () => runs++);
      expect(runs).toBe(0);
      await settle(150);
      expect(runs).toBe(1);
    });

    test("a cleared timer never runs", async () => {
      const { clock, settle } = make();
      let runs = 0;
      const clear = clock.after("test task", 20, () => runs++);
      clear();
      await settle(150);
      expect(runs).toBe(0);
    });

    test("a timer cleared by an earlier one does not run", async () => {
      const { clock, settle } = make();
      const ran: string[] = [];
      const clearLater = clock.after("test task", 60, () => ran.push("later"));
      clock.after("test task", 20, () => {
        ran.push("earlier");
        clearLater();
      });
      await settle(150);
      expect(ran).toEqual(["earlier"]);
    });

    test("a repeating timer runs again and again until cleared", async () => {
      const { clock, advance } = make();
      const third = Promise.withResolvers<void>();
      let runs = 0;
      const period = 5;
      const clear = clock.every("contract repeating task", period, () => {
        if (++runs === 3) third.resolve();
      });
      try {
        advance?.(3 * period);
        await third.promise;
        clear();
        const seen = runs;
        // [LAW:behavior-not-structure] An independently delivered timer
        // crosses the next due period after cancellation on this same clock.
        const crossed = sleep(clock, "contract cancellation witness", 2 * period);
        advance?.(2 * period);
        await crossed;
        expect(runs).toBe(seen);
      } finally {
        clear();
      }
    });

    test("a repeating timer can clear itself from inside its run", async () => {
      const { clock, advance } = make();
      const cleared = Promise.withResolvers<void>();
      let runs = 0;
      const clear = clock.every("self-clearing task", 5, () => {
        runs++;
        clear();
        cleared.resolve();
      });
      advance?.(5);
      await cleared.promise;
      const crossed = sleep(clock, "self-clear witness", 10);
      advance?.(10);
      await crossed;
      expect(runs).toBe(1);
    });

    test("a deferred run waits for the work now running, and runs once", async () => {
      const { clock, settle } = make();
      let runs = 0;
      clock.defer("test task", () => runs++);
      expect(runs).toBe(0);
      await settle(0);
      await settle(20);
      expect(runs).toBe(1);
    });

    test("a deferred run comes ahead of a timer due later", async () => {
      const { clock, settle } = make();
      const ran: string[] = [];
      clock.after("test task", 20, () => ran.push("timer"));
      clock.defer("test task", () => ran.push("deferred"));
      await settle(150);
      expect(ran).toEqual(["deferred", "timer"]);
    });

    test("a cleared deferral never runs", async () => {
      const { clock, settle } = make();
      let runs = 0;
      const clear = clock.defer("test task", () => runs++);
      clear();
      await settle(20);
      expect(runs).toBe(0);
    });

    test("the monotonic reading only moves forward, by at least about what was waited", async () => {
      const { clock, settle } = make();
      const before = clock.monotonic();
      await settle(100);
      expect(clock.monotonic() - before).toBeGreaterThanOrEqual(50);
    });

    test("the wall reading moves with the monotonic one", async () => {
      const { clock, settle } = make();
      const before = clock.now();
      await settle(100);
      expect(clock.now() - before).toBeGreaterThanOrEqual(50);
    });

    test("sleep resolves once its time has passed", async () => {
      const { clock, settle } = make();
      let slept = false;
      void sleep(clock, "test sleep", 20).then(() => (slept = true));
      await settle(150);
      expect(slept).toBe(true);
    });

    test("a signal aborts a sleep with an AbortError carrying the signal's reason", async () => {
      const { clock, settle } = make();
      const stop = new AbortController();
      const reason = new Error("closing");
      const outcome = sleep(clock, "test sleep", 60_000, stop.signal).then(
        () => "slept",
        (e: unknown) => e,
      );
      stop.abort(reason);
      await settle(0);
      const rejected = (await outcome) as Error & { cause?: unknown };
      expect(rejected.name).toBe("AbortError");
      expect(rejected.cause).toBe(reason);
    });

    test("a signal that is already aborted rejects a sleep at once", async () => {
      const { clock } = make();
      const stop = new AbortController();
      stop.abort();
      await expect(sleep(clock, "test sleep", 20, stop.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
    });

    test("a timeout signal aborts with a TimeoutError once its time has passed", async () => {
      const { clock, settle } = make();
      const signal = timeoutSignal(clock, "test deadline", 20);
      expect(signal.aborted).toBe(false);
      await settle(150);
      expect(signal.aborted).toBe(true);
      expect((signal.reason as Error).name).toBe("TimeoutError");
    });
  });
}
