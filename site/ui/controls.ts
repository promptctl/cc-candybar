import { useLayoutEffect, useSyncExternalStore } from "react";
import { bodyOf } from "../../src/render/part";
import type { Cell, Display } from "../guide-api";
import type { HitMap } from "./grid";
import type { Player } from "./player";
import { snapshot } from "./snapshot";

// [LAW:types-are-the-program] Controls take the drawing together with
// the surface that owns its input. On a page React paints both together.
// In the console the published hit map owns them, even for WebKit rows.
export function pageBar(display: Display) {
  return { display, visible: display.lines.length, cells: undefined, current: () => display.current() };
}
export type BarSurface = HitMap | ReturnType<typeof pageBar>;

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
  return snapshot<Settled>(undefined, (prior, next) =>
    prior === next || (!!prior && !!next && prior.size === next.size && [...next].every(key => prior.has(key))));
}

export function useSettled(player: Player) {
  const { subscribe, get } = player.controls;
  return useSyncExternalStore(subscribe, get);
}

// A surface whose controls activate watches the pointer stream while it is
// mounted, so the press each activation answers was seen.
export function usePresses(player: Player) {
  useLayoutEffect(() => player.presses.watch(document), [player]);
}

export function available(settled: Settled, cell: Cell) {
  return !settled || settled.has(target(cell) ?? null);
}
