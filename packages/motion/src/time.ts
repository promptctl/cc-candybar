import { MotionError, type Clock } from "./contract.js";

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
