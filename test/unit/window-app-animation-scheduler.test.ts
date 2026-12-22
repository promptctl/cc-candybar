import { animatePanel } from "../../src/window-app/animation-scheduler";
import {
  displayClock,
  displayWake,
  nextAnimationSchedule,
  scheduleAnimation,
} from "../../src/render/animation-scheduler";

test("a ready native panel samples by timer when WebKit hides its child document", () => {
  expect(nextAnimationSchedule("hidden", 0)).toEqual({
    kind: "timer",
    delayMs: 8,
    afterDeadline: "sample",
  });
  expect(nextAnimationSchedule("hidden", 40)).toEqual({
    kind: "timer",
    delayMs: 40,
    afterDeadline: "sample",
  });
});

test("visible short deadlines follow the display clock", () => {
  expect(nextAnimationSchedule("visible", 0)).toEqual({
    kind: "frame",
  });
  expect(nextAnimationSchedule("visible", 16)).toEqual({
    kind: "frame",
  });
});

test("visible long deadlines wait on a timer, then return to the display clock", () => {
  expect(nextAnimationSchedule("visible", 40)).toEqual({
    kind: "timer",
    delayMs: 40,
    afterDeadline: "frame",
  });
});

test("an unscheduled deadline stops the clock", () => {
  expect(nextAnimationSchedule("visible", Number.POSITIVE_INFINITY)).toEqual({
    kind: "stopped",
  });
});

test("a bad deadline leaves the pending display intact", () => {
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible" as const,
  });
  const frames = new Map<number, () => void>();
  let id = 0,
    drawn = 0;
  const clock = {
    document,
    performance: { now: () => 0 },
    requestAnimationFrame(tick: () => void) {
      frames.set(++id, tick);
      return id;
    },
    cancelAnimationFrame(frame: number) {
      frames.delete(frame);
    },
    setTimeout() {
      throw Error("Unexpected timer");
    },
    clearTimeout() {
      throw Error("Unexpected timer");
    },
  };
  const wake = displayWake(clock, clock.performance.now, () => {
    drawn++;
  });
  wake.request(0);
  expect(() => wake.request(NaN)).toThrow(RangeError);
  expect(() => nextAnimationSchedule("hidden", -Infinity)).toThrow(RangeError);
  expect([...frames.keys()]).toEqual([1]);
  frames.get(1)!();
  expect(drawn).toBe(1);
  wake.dispose();
});

test("shared display turns keep cancellation and reentrant requests independent", () => {
  const document = Object.assign(new EventTarget(), {
    visibilityState: "hidden" as const,
  });
  const timers = new Map<number, () => void>();
  let id = 0;
  const clock = displayClock({
    document,
    performance: { now: () => 0 },
    requestAnimationFrame() {
      throw Error("Unexpected display request");
    },
    cancelAnimationFrame() {
      throw Error("Unexpected display request");
    },
    setTimeout(tick) {
      timers.set(++id, tick);
      return id;
    },
    clearTimeout(timer) {
      timers.delete(timer);
    },
  });
  const events: string[] = [];
  function advance() {
    expect(timers.size).toBe(1);
    const [current, run] = Array.from(timers)[0]!;
    timers.delete(current);
    run();
  }
  clock.requestAnimationFrame(() => {
    events.push("first");
    clock.cancelAnimationFrame(other);
    clock.requestAnimationFrame(() => events.push("later"));
  });
  const other = clock.requestAnimationFrame(() => events.push("cancelled"));
  advance();
  expect(events).toEqual(["first"]);
  advance();
  expect(events).toEqual(["first", "later"]);
  expect(timers.size).toBe(0);
});

test("closing between the deadline and the display frame cancels the pending paint", () => {
  const timers: Array<() => void> = [];
  const frames: Array<() => void> = [];
  const cancel = scheduleAnimation(
    {
      document: { visibilityState: "visible" },
      setTimeout: (tick) => timers.push(tick),
      clearTimeout: (id) => timers.splice(id - 1, 1),
      requestAnimationFrame: (tick) => frames.push(tick),
      cancelAnimationFrame: (id) => frames.splice(id - 1, 1),
    },
    40,
    () => {
      throw new Error("paint after close");
    },
  );
  for (const fire of timers) fire();
  expect(frames).toHaveLength(1);
  cancel();
  expect(frames).toHaveLength(0);
});

test("a returning panel and visibility changes keep the original deadline until disposal", () => {
  let now = 9000;
  const document = Object.assign(new EventTarget(), {
    visibilityState: "hidden" as const,
  });
  const timers = new Map<number, number>();
  let sequence = 0;
  const dispose = animatePanel(
    {
      document,
      requestAnimationFrame() {
        throw new Error("A hidden document cannot animate by frame");
      },
      cancelAnimationFrame() {},
      setTimeout(_tick, delay) {
        timers.set(++sequence, delay);
        return sequence;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
    () => now,
    10000,
    () => undefined,
  );
  expect([...timers.values()]).toEqual([1000]);
  now += 400;
  document.dispatchEvent(new Event("visibilitychange"));
  expect([...timers.values()]).toEqual([600]);
  dispose();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(timers.size).toBe(0);
});
