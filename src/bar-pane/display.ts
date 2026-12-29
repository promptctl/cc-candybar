import { sameBindings, sameHover, type Hover } from "../click/gesture.js";
import type { Hit, HitMap } from "../render/hit-map.js";
import type { Cell, MouseEvent } from "./mouse.js";
import { hitAt, touchOf } from "./hit-test.js";
import { paint, paintChanges, paintedLines } from "./paint.js";

interface Drawing {
  text: string;
  lines: number;
  hits: HitMap;
}

// [LAW:no-ambient-temporal-coupling] Resizing the tmux pane can suspend
// a draw. A press still belongs to the last painted lines during that wait.
export function paneDisplay(initial: string, changed: () => void = () => {}) {
  function drawing(text: string, hits: HitMap = []): Drawing {
    const lines = paintedLines(text).length;
    return { text, lines, hits: hits.slice(0, lines) };
  }
  let next = drawing(initial);
  let drawn: (Drawing & { rows: number; columns?: number }) | undefined;
  // [LAW:one-source-of-truth] The painted hit owns the press. Two buttons
  // can name the same action, even with different gesture bindings.
  let pointer:
    | { at: Cell; hit: Hit | undefined; mouseDown: boolean }
    | undefined;
  const hover = (): Hover => ({
    hover: pointer?.hit?.action ?? null,
    mouseDown: pointer?.mouseDown ?? false,
  });
  function point(
    at: Cell,
    hit: Hit | undefined,
    down: "start" | "continue" | "end",
  ) {
    const before = hover();
    const mouseDown =
      !!hit &&
      (down === "start" ||
        (down === "continue" &&
          pointer?.mouseDown === true &&
          pointer.at.row === at.row &&
          pointer.hit?.from === hit.from &&
          pointer.hit.action === hit.action &&
          sameBindings(pointer.hit.links, hit.links)));
    pointer = { at, hit, mouseDown };
    if (!sameHover(before, hover())) changed();
  }
  return {
    hover,
    resetPointer() {
      pointer = undefined;
    },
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
      if (pointer)
        point(pointer.at, hitAt(drawn.hits, rows, pointer.at), "continue");
    },
    touch(event: MouseEvent) {
      const touch = touchOf(drawn?.hits ?? [], drawn?.rows ?? 0, event);
      if (touch)
        point(
          event.at,
          touch.hit,
          touch.press
            ? "start"
            : event.kind === "motion" && event.drag
              ? "continue"
              : "end",
        );
      return touch;
    },
  };
}
