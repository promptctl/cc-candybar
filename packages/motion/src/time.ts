import { MotionError, type Clock } from "./contract.js";

// [LAW:one-source-of-truth] Thirds of a microsecond represent both whole
// microseconds and the 120 Hz solver period exactly.
export const unitsPerMs = 3000;
export const unitsPerSecond = 1000 * unitsPerMs;

export function units(ms: number) {
  return Math.round(ms * unitsPerMs);
}

// [LAW:no-ambient-temporal-coupling] Round readings from one fixed origin.
// Rounding each gap instead would make a display turn change the next step.
export function physicalTime(hostMs = 0, origin = 0) {
  return (nowMs: number) => {
    const instant = origin + units(nowMs - hostMs);
    if (!Number.isSafeInteger(instant))
      throw new MotionError("Time outside the motion clock's range");
    return instant;
  };
}

// [LAW:no-ambient-temporal-coupling] The outer command dates every nested
// change on this world alone, including host commits and occurrences.
export function timeline(clock: Clock["performance"]) {
  let last = 0;
  let batchTime: number | undefined;
  function now() {
    if (batchTime !== undefined) return batchTime;
    const t = clock.now();
    if (!Number.isFinite(t) || t < last)
      throw new MotionError("The motion clock must be finite and monotonic");
    last = t;
    return t;
  }
  return {
    now,
    batch(commands: () => void) {
      if (batchTime !== undefined) return commands();
      batchTime = now();
      try {
        commands();
      } finally {
        batchTime = undefined;
      }
    },
  };
}
