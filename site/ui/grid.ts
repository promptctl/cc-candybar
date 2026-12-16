import type { Terminal } from "@xterm/xterm";
import type { Cell, Display, Fragment } from "../guide-api";

// [LAW:one-source-of-truth] Read xterm's committed cell widths. A UTF-16
// offset in a run is not a screen column (emoji, wide and combining text).
export function hitMap(term: Terminal, grid: HTMLElement, display: Display, first: number) {
  const buffer = term.buffer.active;
  const box = grid.getBoundingClientRect();
  const parent = grid.closest<HTMLElement>(".agent-shell")!;
  const pane = parent.getBoundingClientRect();
  const width = box.width / term.cols;
  const height = box.height / term.rows;
  const top = first + buffer.baseY - buffer.viewportY;
  const boxes = new Map<Cell | Fragment, { left: number; width: number; top: number; height: number }>();
  const visible = Math.max(0, Math.min(display.lines.length, term.rows - top));
  for (let y = 0; !display.window && y < visible; y++) {
    const row = buffer.getLine(buffer.baseY + first + y)!;
    const columns = new Map([[0, 0]]);
    let offset = 0;
    for (let x = 0; x < row.length; x++) {
      const cell = row.getCell(x)!;
      const chars = cell.getChars();
      if (!chars) continue;
      offset += chars.length;
      columns.set(offset, x + cell.getWidth());
    }
    function place(groups: readonly (Cell | Fragment)[]) {
      let end = 0;
      for (const group of groups) {
        const start = end;
        for (const run of group.runs) end += run.text.length;
        const left = columns.get(start) ?? term.cols;
        const right = columns.get(end) ?? term.cols;
        boxes.set(group, {
          left: left * width,
          width: (right - left) * width,
          top: y * height,
          height,
        });
      }
    }
    place(display.lines[y]!);
    place(display.fragments[y]!);
  }
  return {
    display,
    visible,
    boxes: display.window ? undefined : boxes,
    style: {
      // [LAW:one-source-of-truth] Both axes are relative to the pane's
      // content. Its viewport can scroll in either direction at large sizes.
      left: box.left - pane.left - parent.clientLeft + parent.scrollLeft,
      top: box.top - pane.top - parent.clientTop + parent.scrollTop + top * height,
      width: box.width,
      lineHeight: height + "px",
      fontSize: term.options.fontSize,
      height: visible * height,
    },
  };
}

export type HitMap = ReturnType<typeof hitMap>;
