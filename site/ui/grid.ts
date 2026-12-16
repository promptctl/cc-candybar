import type { Terminal } from "@xterm/xterm";
import type { Cell, Display, Fragment } from "../guide-api";
import { pictureOf, type Glyph } from "../../src/render/picture";
import type { MeasuredBar } from "../../src/window-app/geometry";
import type { Rect } from "../../src/window-app/tool-trace";

// [LAW:one-source-of-truth] Read xterm's committed cell widths. A UTF-16
// offset in a run is not a screen column (emoji, wide and combining text).
export function hitMap(
  term: Terminal,
  grid: HTMLElement,
  display: Display,
  first: number,
) {
  const buffer = term.buffer.active;
  const box = grid.getBoundingClientRect();
  const parent = grid.closest<HTMLElement>(".agent-shell")!;
  const pane = parent.getBoundingClientRect();
  const cols = term.cols;
  const width = box.width / cols;
  const height = box.height / term.rows;
  const top = first + buffer.baseY - buffer.viewportY;
  const boxes = new Map<
    Cell | Fragment,
    { left: number; width: number; top: number; height: number }
  >();
  const visible = Math.max(0, Math.min(display.lines.length, term.rows - top));
  const edges: Map<number, number>[] = [];
  function extent(y: number, start: number, end: number): Rect {
    const columns = edges[y]!;
    const left = columns.get(start) ?? cols;
    const right = columns.get(end) ?? cols;
    return { x: left * width, y: y * height, w: (right - left) * width, h: height };
  }
  for (let y = 0; !display.window && y < visible; y++) {
    const row = buffer.getLine(buffer.baseY + first + y)!;
    const columns = new Map([[0, 0]]);
    edges.push(columns);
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
        const rect = extent(y, start, end);
        boxes.set(group, { left: rect.x, width: rect.w, top: rect.y, height: rect.h });
      }
    }
    place(display.lines[y]!);
    place(display.fragments[y]!);
  }
  return {
    display,
    visible,
    measure(): MeasuredBar {
      const picture = pictureOf(
        display.lines.slice(0, edges.length).map((line) => ({
          runs: line.flatMap((group) => group.runs),
        })),
      );
      const bounds = new Map<Glyph, Rect>();
      for (const line of picture.lines)
        for (const glyph of line)
          bounds.set(glyph, extent(glyph.row, glyph.offset, glyph.offset + glyph.text.length));
      return { picture, bounds };
    },
    boxes: display.window ? undefined : boxes,
    style: {
      // [LAW:one-source-of-truth] Both axes are relative to the pane's
      // content. Its viewport can scroll in either direction at large sizes.
      left: box.left - pane.left - parent.clientLeft + parent.scrollLeft,
      top:
        box.top - pane.top - parent.clientTop + parent.scrollTop + top * height,
      width: box.width,
      lineHeight: height + "px",
      fontSize: term.options.fontSize,
      height: visible * height,
    },
  };
}

export type HitMap = ReturnType<typeof hitMap>;
