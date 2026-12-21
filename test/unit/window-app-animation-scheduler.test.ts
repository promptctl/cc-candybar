import { animatePanel } from "../../src/window-app/animation-scheduler";
import {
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
