import type { Identity } from "./access.js";
import type { Tick } from "./description.js";
import type { AdvanceNeed } from "./needs.js";
import type { Calculation } from "./order.js";

export type Trigger<W extends symbol> =
  | { readonly kind: "installed" }
  | { readonly kind: "compare" }
  | { readonly kind: "topology"; readonly cause: string }
  | {
      readonly kind: "input";
      readonly role: PropertyKey;
      readonly endpoint: Identity<W>;
    }
  | { readonly kind: "override"; readonly target: Identity<W> }
  | { readonly kind: "contribution"; readonly source: string }
  | { readonly kind: "deadline"; readonly tick: Tick; readonly cause: string }
  | AdvanceNeed;

// A demand may lead a delivery. Keep the delivery with that queue entry so
// replacing demand cannot erase independently scheduled work.
export type DemandTrigger<W extends symbol> = Extract<
  Trigger<W>,
  { kind: "advance" | "deadline" }
>;
export type Signal<W extends symbol> = Exclude<Trigger<W>, DemandTrigger<W>>;
export type Queued<W extends symbol> =
  | Signal<W>
  | (DemandTrigger<W> & { readonly signal?: Signal<W> });

export interface Due<W extends symbol> {
  readonly step: Calculation<W>;
  readonly reason: Trigger<W>;
}
// The rank comes from dependency order, independent of which inputs change.
// Retain a single pending evaluation at a join even when both arms change.
export function work<T extends object>(
  ready: ReadonlyMap<T, { kind: string }>,
  rank: ReadonlyMap<T, number>,
  additional?: ReadonlyMap<T, { kind: string }>,
) {
  const scheduled = new Set<T>();
  // A comparison waits at the producer's position, after every possible
  // input. A delivery or changed dependency promotes it to an evaluation.
  let comparisons: Set<T> | undefined;
  function queue(items: ReadonlyMap<T, { kind: string }>) {
    for (const [step, reason] of items) {
      scheduled.add(step);
      if (reason.kind === "compare") (comparisons ??= new Set()).add(step);
    }
  }
  queue(ready);
  if (additional) queue(additional);
  function position(item: T) {
    const index = rank.get(item);
    if (index === undefined) throw Error("unplanned calculation");
    return index;
  }
  // Retain the visited prefix in execution order. Newly woken consumers
  // enter the remaining suffix, always after their producers.
  const ordered = Array.from(scheduled).sort(
    (a, b) => position(a) - position(b),
  );
  let next = 0;
  return {
    scheduled,
    runs: (item: T) => scheduled.has(item) && !comparisons?.has(item),
    get evaluated() {
      return comparisons?.size
        ? ordered.filter((item) => !comparisons?.has(item))
        : ordered;
    },
    next: () => ordered[next++],
    add(item: T) {
      comparisons?.delete(item);
      if (scheduled.has(item)) return;
      scheduled.add(item);
      const at = position(item);
      let lo = next,
        hi = ordered.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const other = ordered[mid];
        if (other && position(other) < at) lo = mid + 1;
        else hi = mid;
      }
      ordered.splice(lo, 0, item);
    },
  };
}
