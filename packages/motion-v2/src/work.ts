import type { Identity } from "./access.js";
import type { Tick } from "./description.js";
import type { AdvanceNeed } from "./needs.js";
import type { Calculation } from "./order.js";

export type Trigger<W extends symbol> =
  | { readonly kind: "installed" }
  | {
      readonly kind: "input";
      readonly role: PropertyKey;
      readonly endpoint: Identity<W>;
    }
  | { readonly kind: "override"; readonly target: Identity<W> }
  | { readonly kind: "contribution"; readonly source: string }
  | { readonly kind: "deadline"; readonly tick: Tick; readonly cause: string }
  | AdvanceNeed;

export interface Due<W extends symbol> {
  readonly step: Calculation<W>;
  readonly reason: Trigger<W>;
}
// The rank comes from dependency order, independent of which inputs change.
// Retain a single pending evaluation at a join even when both arms change.
export function work<T extends object>(
  ready: Iterable<T>,
  rank: ReadonlyMap<T, number>,
  additional?: Iterable<T>,
) {
  const scheduled = new Set(ready);
  if (additional) for (const step of additional) scheduled.add(step);
  function position(item: T) {
    const index = rank.get(item);
    if (index === undefined) throw Error("unplanned calculation");
    return index;
  }
  const remaining = Array.from(scheduled).sort(
    (a, b) => position(b) - position(a),
  );
  return {
    scheduled,
    next: () => remaining.pop(),
    add(item: T) {
      if (scheduled.has(item)) return;
      scheduled.add(item);
      const at = position(item);
      let lo = 0,
        hi = remaining.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const other = remaining[mid];
        if (other && position(other) > at) lo = mid + 1;
        else hi = mid;
      }
      remaining.splice(lo, 0, item);
    },
  };
}
