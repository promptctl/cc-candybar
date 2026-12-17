import { useSyncExternalStore } from "react";
import { bodyOf } from "../../src/render/part";
import type { Cell } from "../guide-api";
import type { Player } from "./player";

function target(cell: Cell) {
  return cell.runs[0] && bodyOf(cell.runs[0]);
}

// [LAW:one-source-of-truth] A change of reading keeps the press. A new
// action, a different placement or an intervening loss of access ends it.
export function binding(cell: Cell) {
  return JSON.stringify([target(cell), cell.runs[0]?.action, cell.link?.url, cell.link?.gestures]);
}

type Settled = ReadonlySet<string | null> | undefined;

// All controls are available outside a switch. The bar, Inspect and its
// alternate list need a render only when another body becomes usable.
export function controls() {
  let settled: Settled;
  const listeners = new Set<() => void>();
  return {
    get: () => settled,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    show(next: Settled) {
      const prior = settled;
      if (prior === next || (prior && next && prior.size === next.size &&
        [...next].every(key => prior.has(key)))) return;
      settled = next;
      for (const notify of listeners) notify();
    },
  };
}

export function useSettled(player: Player) {
  const { subscribe, get } = player.controls;
  return useSyncExternalStore(subscribe, get);
}

export function available(settled: Settled, cell: Cell) {
  return !settled || settled.has(target(cell) ?? null);
}
