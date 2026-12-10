import { nextAnimationSchedule } from "../../src/window-app/animation-scheduler";

test("a ready native panel samples by timer when WebKit hides its child document", () => {
  expect(nextAnimationSchedule(true, "hidden", 0)).toEqual({
    kind: "timer",
    delayMs: 8,
    afterDeadline: "sample",
  });
  expect(nextAnimationSchedule(true, "hidden", 40)).toEqual({
    kind: "timer",
    delayMs: 40,
    afterDeadline: "sample",
  });
});

test("visible short deadlines follow the display clock", () => {
  expect(nextAnimationSchedule(true, "visible", 0)).toEqual({
    kind: "frame",
  });
  expect(nextAnimationSchedule(true, "visible", 16)).toEqual({
    kind: "frame",
  });
});

test("visible long deadlines wait on a timer, then return to the display clock", () => {
  expect(nextAnimationSchedule(true, "visible", 40)).toEqual({
    kind: "timer",
    delayMs: 40,
    afterDeadline: "frame",
  });
});

test("closed windows and unscheduled deadlines stop", () => {
  expect(nextAnimationSchedule(false, "visible", 0)).toEqual({
    kind: "stopped",
  });
  expect(nextAnimationSchedule(false, "hidden", 0)).toEqual({
    kind: "stopped",
  });
  expect(nextAnimationSchedule(true, "visible", Number.POSITIVE_INFINITY)).toEqual({
    kind: "stopped",
  });
});
