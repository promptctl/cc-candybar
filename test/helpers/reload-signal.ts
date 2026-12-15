import { writeFileSync } from "node:fs";
import { publishByRename } from "../../src/utils/atomic-write";
import { untilTestEnds } from "./test-end";
import { watchClock } from "./watch-clock";
import type {
  ReloadedEntry,
  RenderCacheObservers,
} from "../../src/renderer/render-cache";
import { DEBOUNCE_MS } from "../../src/daemon/cache/watchers";
import {
  holdsWithin,
  withBudget,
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
    onViewChanged: () => {},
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

export interface WatchWrite {
  readonly path: string;
  readonly text: string;
  readonly method: "overwrite" | "replace";
}

export function applyWatchWrite({ method, path, text }: WatchWrite): void {
  if (method === "replace") publishByRename(path, text);
  else writeFileSync(path, text);
}

// Snapshot the batch before any probe can change caller-owned data. A late
// native event then describes exactly the same files and bytes as this round.
export async function untilWritten(
  writes: WatchWrite | readonly WatchWrite[],
  heard: Condition,
  what: What,
): Promise<void> {
  const batch: readonly WatchWrite[] = "method" in writes ? [writes] : writes;
  const fixed = batch.map(({ path, text, method }) => ({ path, text, method }));
  if (fixed.length === 0) throw new Error("a native watch needs a file change");
  // Carry one outstanding probe across rounds, including its late failure.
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
  // [LAW:no-ambient-temporal-coupling] A round may expire while this test
  // still owns the files. Its teardown ends every round and every later write.
  return untilTestEnds(async (owner) => {
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      owner.throwIfAborted();
      fixed.forEach(applyWatchWrite);
      const heard = await withBudget(
        (roundEnd) => holdsWithin(answer, AbortSignal.any([owner, roundEnd])),
        RETRY_MS,
      );
      owner.throwIfAborted();
      if (heard) return;
    }
    throw new Error(
      `${nameOf(what)} did not hold after ${MAX_ROUNDS} mutations ${RETRY_MS} ms apart`,
    );
  }, what);
}
