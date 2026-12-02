import { watchClock } from "./watch-clock";
import type {
  ReloadedEntry,
  RenderCacheObservers,
} from "../../src/renderer/render-cache";
import { DEBOUNCE_MS } from "../../src/daemon/cache/watchers";
import {
  holdsWithinBudget,
  nameOf,
  type Condition,
  type What,
} from "../../scripts/lib/until";

// The cache reloads synchronously when discovery delivers its new snapshot.
// Drive the registry once after the gesture, and require a reload of this entry.
export class ReloadSignal {
  readonly clock = watchClock();
  private readonly counts = new WeakMap<ReloadedEntry, number>();
  readonly observers: RenderCacheObservers = {
    onReload: (entry) => {
      this.counts.set(entry, (this.counts.get(entry) ?? 0) + 1);
    },
  };

  async after(
    entry: ReloadedEntry,
    change: () => void | Promise<void>,
  ): Promise<void> {
    const before = this.counts.get(entry) ?? 0;
    await change();
    this.clock.sweep();
    if ((this.counts.get(entry) ?? 0) === before) {
      throw new Error(
        `the edit and watcher sweep did not reload ${entry.origin.projectDir}`,
      );
    }
  }
}

// [LAW:one-source-of-truth] Derived from the registry's own debounce floor —
// a retry must at least outwait the debounce, or every round re-mutates before
// the first one could possibly have reloaded.
export const RETRY_MS = 4 * DEBOUNCE_MS;
// 48 fresh mutations: far above any delivery latency seen, and ~12 s at the
// cadence above (a round is the cadence plus at most one poll tick), so two
// waits in sequence still end below Jest's 30 s testTimeout and the failure
// is this error, with the test's cleanup run.
const MAX_ROUNDS = 48;

// [LAW:single-enforcer] THE retry-until-heard loop for a watch: `mutate` is
// applied at once and then once per round until `heard` holds, or the wait
// fails by name after MAX_ROUNDS rounds. Rounds refresh the mutation, not a
// probe still in flight.
// [LAW:one-source-of-truth] The cadence and the chances are the constants
// above, so every watch a test proves live gets the same budget. Only a
// delivered event proves a watch live, so `after` is this loop with "heard"
// being a reload, and a test that drives a watch itself passes the condition
// it reads. `mutate` must emit an fs event on every call (a rename over the
// path or a plain overwrite does), and `heard` is read until it holds, so a
// condition over something a later event can move (a count) must be
// at-least, never exactly. [LAW:no-silent-failure] A throw from `mutate`
// lands on the caller's own await, not in a detached timer callback.
// [LAW:no-ambient-temporal-coupling] One probe runs at a time: a probe still
// in flight when its round expires is carried into the next round, so its
// late answer counts and its late throw ends the wait, while the test that
// made it and its daemon are alive. [LAW:no-silent-failure] exception: a probe
// that outlasts every round goes unread and the wait fails by name; `after`'s
// never settles when no reload came.
export async function untilHeard(
  mutate: () => void | Promise<void>,
  heard: Condition,
  what: What,
): Promise<void> {
  let asked: Promise<boolean> | null = null;
  const answer: Condition = () => {
    if (asked) return asked;
    const result = heard();
    if (typeof result === "boolean") return result;
    asked = result.then((held) => {
      if (!held) asked = null;
      return held;
    });
    return asked;
  };
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    await mutate();
    if (await holdsWithinBudget(answer, RETRY_MS)) return;
  }
  throw new Error(
    `${nameOf(what)} did not hold after ${MAX_ROUNDS} mutations ${RETRY_MS} ms apart`,
  );
}
