// What the pointer is on in the frame the pane last painted: the link a press
// opens there, and the action hover names.
//
// [LAW:effects-at-boundaries] Pure.

import { gestureName } from "../click/gesture.js";
import type { Hit, HitMap } from "../render/hit-map.js";
import type { Cell, MouseEvent } from "./mouse.js";
import { lineAtRow } from "./paint.js";

// [LAW:one-source-of-truth] The region under a cell, through the paint's own
// answer for which frame line a terminal row shows.
export function hitAt(
  hits: HitMap,
  paneRows: number,
  at: Cell,
): Hit | undefined {
  const line = lineAtRow(at.row, paneRows, hits.length);
  const column = at.column - 1;
  return line === null
    ? undefined
    : hits[line]?.find((hit) => hit.from <= column && column < hit.to);
}

// [LAW:single-enforcer] A press opens only the signed link for its gesture
// on the exact hit that owns hover. A release never activates that link.
export interface Touch {
  readonly hit: Hit | undefined;
  readonly press: { readonly link: string | undefined } | null;
}

export function touchOf(
  hits: HitMap,
  paneRows: number,
  event: MouseEvent,
): Touch | null {
  if (event.kind === "wheel") return null;
  const hit = hitAt(hits, paneRows, event.at);
  return {
    hit,
    press:
      event.kind === "press"
        ? { link: hit?.links[gestureName(event.gesture)] }
        : null,
  };
}
