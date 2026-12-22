import { nothing } from "../utils/nothing.js";

export type DocumentVisibility = "hidden" | "visible";

export type AnimationSchedule =
  | { kind: "stopped" }
  | { kind: "frame" }
  | { kind: "timer"; delayMs: number; afterDeadline: "sample" | "frame" };

const MAX_TIMER_MS = 2_147_483_647;
const MIN_HIDDEN_DOCUMENT_TIMER_MS = 8;

// [LAW:effects-at-boundaries] The next clock action as data, which
// scheduleAnimation performs. A hidden WebKit document can still own a
// visible native panel, but WebKit suspends its animation frames. Its timer
// samples directly.
export function nextAnimationSchedule(
  documentVisibility: DocumentVisibility,
  delayMs: number,
): AnimationSchedule {
  if (!Number.isFinite(delayMs)) return { kind: "stopped" };
  if (documentVisibility === "hidden")
    return {
      kind: "timer",
      delayMs: Math.max(
        MIN_HIDDEN_DOCUMENT_TIMER_MS,
        Math.min(delayMs, MAX_TIMER_MS),
      ),
      afterDeadline: "sample",
    };
  if (delayMs <= 16) return { kind: "frame" };
  return {
    kind: "timer",
    delayMs: Math.min(delayMs, MAX_TIMER_MS),
    afterDeadline: "frame",
  };
}

// [LAW:locality-or-seam] The display clock both painters schedule on: the
// window's and the guide's. Its time is the moment the light layer draws a
// frame at; scheduling reads only the document and the callbacks. A test
// hands in one it moves by hand.
export interface AnimationClock {
  readonly document: {
    readonly visibilityState: DocumentVisibility;
  };
  readonly performance: { now(): number };
  requestAnimationFrame(tick: () => void): number;
  cancelAnimationFrame(id: number): void;
  setTimeout(tick: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
}

// [LAW:no-ambient-temporal-coupling] One cancellation follows the tick
// from a long deadline to the frame it requests on the child's display.
export function scheduleAnimation(
  win: Omit<AnimationClock, "performance">,
  delayMs: number,
  tick: () => void,
): () => void {
  const next = nextAnimationSchedule(win.document.visibilityState, delayMs);
  function frame() {
    const id = win.requestAnimationFrame(tick);
    return () => win.cancelAnimationFrame(id);
  }
  switch (next.kind) {
    case "stopped":
      return nothing;
    case "frame":
      return frame();
    case "timer": {
      const onDisplay = () => {
        cancel = frame();
      };
      const id = win.setTimeout(
        next.afterDeadline === "sample" ? tick : onDisplay,
        next.delayMs,
      );
      let cancel = () => win.clearTimeout(id);
      return () => cancel();
    }
  }
}

export type DisplayClock = AnimationClock & {
  document: {
    addEventListener(type: "visibilitychange", change: () => void): void;
    removeEventListener(type: "visibilitychange", change: () => void): void;
  };
};

// [LAW:single-enforcer] A visibility change moves the original deadline
// to the new display path. An idle display owns no timer or animation frame.
export function displayWake(
  clock: Omit<DisplayClock, "performance">,
  now: () => number,
  paint: () => void,
) {
  let pending: { due: number; cancel: () => void } | undefined;
  function clear() {
    pending?.cancel();
    pending = undefined;
  }
  function request(due: number) {
    const at = now();
    if (pending && (due === pending.due || (pending.due <= at && due <= at)))
      return;
    clear();
    if (due === Infinity) return;
    const cancel = scheduleAnimation(clock, due - at, () => {
      pending = undefined;
      paint();
    });
    pending = { due, cancel };
  }
  function restart() {
    if (!pending) return;
    const { due } = pending;
    clear();
    request(due);
  }
  clock.document.addEventListener("visibilitychange", restart);
  return {
    request,
    dispose() {
      clock.document.removeEventListener("visibilitychange", restart);
      clear();
    },
  };
}

// [LAW:locality-or-seam] A consumer that wants one cancellable display
// turn can use the same visibility changes as a continuous panel.
export function displayClock(clock: DisplayClock) {
  const now = () => clock.performance.now();
  return {
    performance: clock.performance,
    onDisplay(paint: () => void) {
      const wake = displayWake(clock, now, () => {
        wake.dispose();
        paint();
      });
      try {
        wake.request(now());
        return wake.dispose;
      } catch (error) {
        wake.dispose();
        throw error;
      }
    },
  };
}
