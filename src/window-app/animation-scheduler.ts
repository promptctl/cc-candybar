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
  readonly document: { readonly visibilityState: DocumentVisibility };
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

// [LAW:no-ambient-temporal-coupling] A visibility change restarts the
// clock with only the time left on the displayed frame.
export function animatePanel(
  child: Omit<AnimationClock, "performance"> & {
    document: {
      addEventListener(type: "visibilitychange", change: () => void): void;
      removeEventListener(type: "visibilitychange", change: () => void): void;
    };
  },
  now: () => number,
  until: number,
  paint: () => number | undefined,
): () => void {
  const start = () => scheduleAnimation(child, until - now(), tick);
  function tick() {
    const taken = now();
    const hold = paint();
    if (hold === undefined) return;
    until = taken + hold;
    cancel = start();
  }
  let cancel = start();
  const restart = () => {
    cancel();
    cancel = start();
  };
  child.document.addEventListener("visibilitychange", restart);
  return () => {
    child.document.removeEventListener("visibilitychange", restart);
    cancel();
  };
}
