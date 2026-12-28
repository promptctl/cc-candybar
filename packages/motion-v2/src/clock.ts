import type { Quantity } from "./description.js";
import type { Outcome } from "./outcome.js";

export type Tick = Quantity<"simulation tick">;
export type Step = Quantity<"simulation ms">;
export type Advance = Outcome<undefined> & {
  readonly completed: number;
  readonly tick: Tick;
};

type Run = (
  limit: number,
  commit: (count: number) => void,
) => Outcome<undefined>;

// Only an accepted interval spends a step. Idle time can advance in one
// span. A separately accepted edit cannot increment the simulation clock.
export function clock(step: Step, run: Run) {
  const ms = step.value;
  if (!Number.isFinite(ms) || ms <= 0)
    throw RangeError("expected a positive simulation step");
  let at = 0;
  const instant = (): Tick => ({ unit: "simulation tick", value: at });
  function advance(count: number): Advance {
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Number.isSafeInteger(at + count)
    )
      throw RangeError("expected a representable tick count");
    const start = at,
      end = at + count;
    let outcome: Outcome<undefined>;
    do {
      outcome = run(end - at, (n) => {
        at += n;
      });
    } while (outcome.accepted && at < end);
    return { ...outcome, completed: at - start, tick: instant() };
  }
  return {
    get step(): Step {
      return { unit: "simulation ms", value: ms };
    },
    get tick() {
      return instant();
    },
    advance,
  };
}
