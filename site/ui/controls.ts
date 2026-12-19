import { useState, useSyncExternalStore } from "react";
import { bodyOf } from "../../src/render/part";
import type { Cell } from "../guide-api";
import type { HitMap } from "./grid";
import type { Player } from "./player";

function target(cell: Cell) {
  return cell.runs[0] && bodyOf(cell.runs[0]);
}

// [LAW:one-source-of-truth] A change of reading keeps the press. A new
// action, a different placement or an intervening loss of access ends it.
export function binding(cell: Cell) {
  return JSON.stringify([target(cell), cell.runs[0]?.action, cell.link?.url, cell.link?.gestures]);
}

// [LAW:one-source-of-truth] Both xterm and the animation publish outside
// React. Each snapshot stays current until its owner replaces it.
function snapshot<T>(current: T, same: (a: T, b: T) => boolean = Object.is) {
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    show(next: T) {
      if (same(current, next)) return;
      current = next;
      for (const notify of listeners) notify();
    },
  };
}

// [LAW:no-ambient-temporal-coupling] xterm has already painted when it
// publishes. Deferring this update leaves the old links over the new cells.
export function useViewport() {
  const [{ subscribe, get, show }] = useState(() => snapshot<HitMap | null>(null));
  return { map: useSyncExternalStore(subscribe, get), present: show };
}

type Settled = ReadonlySet<string | null> | undefined;

// All controls are available outside a switch. The bar, Inspect and its
// alternate list need a render only when another body becomes usable.
export function controls() {
  return snapshot<Settled>(undefined, (prior, next) =>
    prior === next || (!!prior && !!next && prior.size === next.size && [...next].every(key => prior.has(key))));
}

export function useSettled(player: Player) {
  const { subscribe, get } = player.controls;
  return useSyncExternalStore(subscribe, get);
}

export function available(settled: Settled, cell: Cell) {
  return !settled || settled.has(target(cell) ?? null);
}
