import { MotionError, type Clock } from "./contract.js";

// [LAW:one-source-of-truth] Thirds of a microsecond represent both whole
// microseconds and the 120 Hz solver period exactly.
export const unitsPerMs = 3000;
export const unitsPerSecond = 1000 * unitsPerMs;

export function units(ms: number) {
  return Math.round(ms * unitsPerMs);
}

// [LAW:no-ambient-temporal-coupling] A checkpoint can fall between units.
// Keep that phase in the clock mapping. Only a complete world date rounds.
export class PhysicalTime {
  constructor(
    private readonly hostMs = 0,
    private readonly originMs = 0,
  ) {}

  // Save this unrounded value across runtimes. Structured cloning drops class methods.
  position(nowMs: number) {
    return this.originMs + (nowMs - this.hostMs);
  }

  rebase(at: number, now: number) {
    return new PhysicalTime(now, this.position(at));
  }

  at(nowMs: number) {
    const instant = units(this.position(nowMs));
    if (!Number.isSafeInteger(instant))
      throw new MotionError("Time outside the motion clock's range");
    return instant;
  }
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
