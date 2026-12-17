import type { HitMap } from "../render/hit-map.js";
import type { MouseEvent } from "./mouse.js";
import { touchOf } from "./hit-test.js";
import { paint, paintChanges, paintedLines } from "./paint.js";

interface Drawing {
  text: string;
  lines: number;
  hits: HitMap;
}

// [LAW:no-ambient-temporal-coupling] Resizing the tmux pane can suspend
// a draw. A press still belongs to the last painted lines during that wait.
export function paneDisplay(initial: string) {
  function drawing(text: string, hits: HitMap = []): Drawing {
    const lines = paintedLines(text).length;
    return { text, lines, hits: hits.slice(0, lines) };
  }
  let next = drawing(initial);
  let drawn: (Drawing & { rows: number; columns?: number }) | undefined;
  return {
    offer(text: string, hits: HitMap = []) {
      next = drawing(text, hits);
    },
    get rows() {
      return next.lines;
    },
    // Resize invalidates the incremental paint baseline. The visible
    // controls still belong to the previous draw until its replacement.
    resized() {
      if (drawn) drawn.columns = undefined;
    },
    clear() {
      drawn = undefined;
    },
    paint(rows: number, columns: number, write: (bytes: string) => void) {
      const current = next;
      const bytes =
        drawn && drawn.rows === rows && drawn.columns === columns
          ? paintChanges(drawn.text, current.text, rows, columns)
          : paint(current.text, rows).bytes;
      if (bytes) write(bytes);
      // An updated gesture can have the same visible ANSI.
      drawn = { ...current, rows, columns };
    },
    touch(event: MouseEvent) {
      return touchOf(drawn?.hits ?? [], drawn?.rows ?? 0, event);
    },
  };
}
