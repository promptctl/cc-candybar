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
  if (delayMs === Infinity) return { kind: "stopped" };
  if (!Number.isFinite(delayMs))
    throw new RangeError("Expected a finite display delay or Infinity");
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
      return () => undefined;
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
  let pending: { due: number; cancel?: () => void } | undefined;
  function clear() {
    const old = pending;
    pending = undefined;
    old?.cancel?.();
  }
  function request(due: number) {
    if (due === Infinity) {
      clear();
      return;
    }
    const at = now();
    if (!Number.isFinite(at) || !Number.isFinite(due))
      throw new RangeError("Expected a finite display time and deadline");
    if (pending && (due === pending.due || (pending.due <= at && due <= at)))
      return;
    clear();
    const ticket: { due: number; cancel?: () => void } = { due };
    pending = ticket;
    try {
      ticket.cancel = scheduleAnimation(clock, due - at, () => {
        if (pending !== ticket) return;
        pending = undefined;
        paint();
      });
    } catch (error) {
      if (pending === ticket) pending = undefined;
      throw error;
    }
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

// [LAW:locality-or-seam] Present a browser-shaped clock backed by the same
// wake as a native panel. Callbacks queued during a turn run on the next one.
// One visibility listener covers the entire run and none survives idle.
export function displayClock(clock: DisplayClock) {
  const now = () => clock.performance.now();
  const waiting = new Map<number, () => void>();
  let sequence = 0;
  let wake: ReturnType<typeof displayWake> | undefined;
  function idle() {
    if (waiting.size) return;
    wake?.dispose();
    wake = undefined;
  }
  function turn() {
    const errors: unknown[] = [];
    for (const [id, callback] of [...waiting]) {
      if (!waiting.delete(id)) continue;
      try {
        callback();
      } catch (error) {
        errors.push(error);
      }
    }
    idle();
    if (errors.length)
      throw new AggregateError(errors, "Display callbacks failed");
  }
  return {
    performance: clock.performance,
    requestAnimationFrame(callback: () => void) {
      const id = ++sequence;
      waiting.set(id, callback);
      try {
        wake ??= displayWake(clock, now, turn);
        wake.request(now());
      } catch (error) {
        waiting.delete(id);
        idle();
        throw error;
      }
      return id;
    },
    cancelAnimationFrame(id: number) {
      waiting.delete(id);
      idle();
    },
  };
}
