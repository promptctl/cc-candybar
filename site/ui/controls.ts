import { bodyOf } from "../../src/render/part";
import type { Cell, Display } from "../guide-api";
import type { HitMap } from "./grid";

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
