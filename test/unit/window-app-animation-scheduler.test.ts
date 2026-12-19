import {
  nextAnimationSchedule,
  scheduleAnimation,
} from "../../src/window-app/animation-scheduler";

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
  const timers: (() => void)[] = [];
  const frames: (() => void)[] = [];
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
