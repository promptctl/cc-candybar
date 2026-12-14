// What every clock promises its owner: a task that throws or rejects is
// reported once, under its name, at the wall reading when it was caught, and
// the clock goes on. The held clock is built over its timers as the process's
// is over the machine's (src/time.ts), so this is the process's clock.

import { clockOver, rethrowing, type ReportThrow } from "../../src/time";
import { heldClock } from "../helpers/held-clock";

const START = new Date("2026-01-01T00:00:00Z");

function rig() {
  const reported: Array<{ task: string; thrown: unknown; at: number }> = [];
  const report: ReportThrow = (task, thrown, at) =>
    reported.push({ task, thrown, at });
  return {
    clock: heldClock(START, (source) => clockOver(source, report)),
    reported,
  };
}

const broke = new Error("it broke");

test("a native interval delivered early waits for its monotonic deadline", () => {
  const clock = heldClock(START, (source) => clockOver({
    ...source,
    interval: (ms, fire, options) => source.interval(Math.max(1, ms - 1), fire, options),
  }, rethrowing));
  const fire = jest.fn();
  const stop = clock.every("probe", 5, fire);
  for (let count = 0; count < 2; count++) {
    clock.advance(4);
    expect(fire).toHaveBeenCalledTimes(count);
    clock.advance(1);
    expect(fire).toHaveBeenCalledTimes(count + 1);
  }
  stop();
  expect(clock.pending()).toBe(0);
});

test("a native timer delivered early waits for its monotonic deadline, then runs once", () => {
  const clock = heldClock(START, (source) => clockOver({
    ...source,
    timer: (ms, fire, options) => source.timer(Math.max(1, ms - 1), fire, options),
  }, rethrowing));
  const fire = jest.fn();
  clock.after("probe", 5, fire);
  clock.advance(4);
  expect(fire).not.toHaveBeenCalled();
  clock.advance(1);
  expect(fire).toHaveBeenCalledTimes(1);
  clock.advance(50);
  expect(fire).toHaveBeenCalledTimes(1);
  expect(clock.pending()).toBe(0);
});

test("a repeating timer whose re-arm throws keeps the interval it had, and still runs", () => {
  let arms = 0;
  const clock = heldClock(START, (source) => clockOver({
    ...source,
    interval: (ms, fire, options) => {
      arms++;
      if (arms === 2) throw broke;
      return source.interval(Math.max(1, ms - 1), fire, options);
    },
  }, rethrowing));
  const fire = jest.fn();
  const stop = clock.every("probe", 5, fire);
  // The native interval comes a millisecond early, and re-arming for the
  // remaining millisecond throws.
  expect(() => clock.advance(4)).toThrow(broke);
  expect(fire).not.toHaveBeenCalled();
  clock.advance(4);
  expect(fire).toHaveBeenCalledTimes(1);
  stop();
});

test("a zero delay runs once at once, and a zero period repeats each millisecond", () => {
  const { clock } = rig();
  const once = jest.fn();
  const every = jest.fn();
  clock.after("now", 0, once);
  const stop = clock.every("tight", 0, every);
  clock.advance(0);
  expect(once).toHaveBeenCalledTimes(1);
  expect(every).not.toHaveBeenCalled();
  clock.advance(3);
  expect(every).toHaveBeenCalledTimes(3);
  stop();
  expect(clock.pending()).toBe(0);
});

test("a period past the native timer's reach runs once each period", () => {
  const { clock } = rig();
  const fire = jest.fn();
  const period = 40 * 24 * 60 * 60 * 1000;
  const stop = clock.every("monthly", period, fire);
  clock.advance(period - 1);
  expect(fire).not.toHaveBeenCalled();
  clock.advance(1);
  expect(fire).toHaveBeenCalledTimes(1);
  clock.advance(period);
  expect(fire).toHaveBeenCalledTimes(2);
  stop();
});

test("a delay that is no finite number is refused by name", () => {
  const { clock } = rig();
  expect(() => clock.after("broken", Number.NaN, () => {})).toThrow(/broken/);
  expect(() => clock.every("broken", Infinity, () => {})).toThrow(/broken/);
});

test("every portion of an unreferenced multi-week wait lets the process exit", () => {
  const unref: Array<boolean | undefined> = [];
  const clock = heldClock(START, (source) => clockOver({
    ...source,
    timer(ms, fire, options) {
      unref.push(options?.unref);
      return source.timer(ms, fire, options);
    },
  }, rethrowing));
  const duration = 600 * 60 * 60 * 1000;
  clock.after("long expiry", duration, () => {}, { unref: true });
  clock.advance(duration);
  expect(unref.length).toBeGreaterThan(1);
  expect(unref.every((value) => value === true)).toBe(true);
});

// A rejection is caught a few microtasks after the task returns; the unit
// tier takes no turn of the real loop, so the case drains them.
const drained = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

test("a timer's throw is reported once with its name and the moment it was caught", () => {
  const { clock, reported } = rig();
  clock.after("menu close", 250, () => {
    throw broke;
  });
  clock.advance(1_000);
  expect(reported).toEqual([
    { task: "menu close", thrown: broke, at: START.getTime() + 250 },
  ]);
});

test("a timer's rejection is reported once with its name", async () => {
  const { clock, reported } = rig();
  clock.after("git refresh /repo", 10, () => Promise.reject(broke));
  clock.advance(10);
  await drained();
  expect(reported).toEqual([
    { task: "git refresh /repo", thrown: broke, at: START.getTime() + 10 },
  ]);
});

test("a repeating task that throws runs again on its next period", () => {
  const { clock, reported } = rig();
  let runs = 0;
  clock.every("session sweep", 100, () => {
    runs++;
    throw broke;
  });
  clock.advance(300);
  expect(runs).toBe(3);
  expect(reported.map(({ task }) => task)).toEqual([
    "session sweep",
    "session sweep",
    "session sweep",
  ]);
});

test("a deferred task's throw is reported on the turn it runs", () => {
  const { clock, reported } = rig();
  clock.defer("frame stream reopen", () => {
    throw broke;
  });
  expect(reported).toEqual([]);
  clock.advance(0);
  expect(reported).toEqual([
    { task: "frame stream reopen", thrown: broke, at: START.getTime() },
  ]);
});

test("a detached task runs now; its throw and its later rejection are reported, and neither reaches its starter", async () => {
  const { clock, reported } = rig();
  let ran = false;
  expect(() =>
    clock.detach("daemon log flush", () => {
      ran = true;
      throw broke;
    }),
  ).not.toThrow();
  expect(ran).toBe(true);
  clock.detach("url click landing", () => Promise.reject(broke));
  await drained();
  expect(reported.map(({ task }) => task)).toEqual([
    "daemon log flush",
    "url click landing",
  ]);
});

test("a task's rejecting thenable is reported as a promise's rejection is", async () => {
  const { clock, reported } = rig();
  const thenable: PromiseLike<never> = {
    then: (_ok, fail) => {
      fail?.(broke);
      return thenable;
    },
  };
  clock.detach("forge lookup", () => thenable);
  await drained();
  expect(reported).toEqual([
    { task: "forge lookup", thrown: broke, at: START.getTime() },
  ]);
});

test("a command's clock ends on a task's throw, naming the task, with the throw as its cause", () => {
  const clock = heldClock(START, (source) => clockOver(source, rethrowing));
  clock.after("install currency", 10, () => {
    throw broke;
  });
  expect(() => clock.advance(10)).toThrow(
    expect.objectContaining({
      message: "install currency threw",
      cause: broke,
    }),
  );
});

test("a detached task's sync throw is reported as its rejection is, after its starter returns, so no reporter throws into the starter", async () => {
  const { clock, reported } = rig();
  clock.detach("daemon log flush", () => {
    throw broke;
  });
  expect(reported).toEqual([]);
  await drained();
  expect(reported).toEqual([
    { task: "daemon log flush", thrown: broke, at: START.getTime() },
  ]);
});

test("a failure an owner holds as a value is reported as its task's", async () => {
  const { clock, reported } = rig();
  clock.failed("config discovery /repo", broke);
  expect(reported).toEqual([]);
  await drained();
  expect(reported).toEqual([
    { task: "config discovery /repo", thrown: broke, at: START.getTime() },
  ]);
});

test("a task that settles cleanly reports nothing, whatever it returns", async () => {
  const { clock, reported } = rig();
  clock.after("a", 0, () => 42);
  clock.detach("b", () => Promise.resolve("done"));
  clock.advance(0);
  await drained();
  expect(reported).toEqual([]);
});
