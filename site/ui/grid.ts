import type { Terminal } from "@xterm/xterm";
import type { Cell, Display, Fragment } from "../guide-api";
import { sealed, Segment } from "@promptctl/rich-js";
import { pictureOfCells, type PaintedCell, type Glyph } from "../../src/render/picture";
import type { MeasuredBar } from "../../src/window-app/geometry";
import type { Rect } from "../../src/window-app/tool-trace";

// [LAW:one-source-of-truth] Read xterm's committed cell widths. A UTF-16
// offset in a run is not a screen column (emoji, wide and combining text).
export function hitMap(term: Terminal, grid: HTMLElement, display: Display, first: number) {
  const buffer = term.buffer.active;
  const box = grid.getBoundingClientRect();
  const parent = grid.closest<HTMLElement>(".agent-shell")!;
  const pane = parent.getBoundingClientRect();
  const cols = term.cols;
  const width = box.width / cols;
  const height = box.height / term.rows;
  const top = first + buffer.baseY - buffer.viewportY;
  const boxes = new Map<Cell | Fragment, { left: number; width: number; top: number; height: number }>();
  const visible = Math.max(0, Math.min(display.lines.length, term.rows - top));
  const cells: PaintedCell[][] = [];
  const { foreground, background } = term.options.theme ?? {};
  function extent(y: number, left: number, right: number): Rect {
    return {
      x: left * width,
      y: y * height,
      w: (right - left) * width,
      h: height,
    };
  }
  for (let y = 0; !display.window && y < visible; y++) {
    const row = buffer.getLine(buffer.baseY + first + y)!;
    const runs = display.lines[y]!.flatMap((group) => group.runs);
    const line: PaintedCell[] = [];
    cells.push(line);
    // [LAW:single-enforcer] ANSI removes some input (e.g. unused soft
    // hyphens). Use the exact encoder's run boundaries before associating
    // writes with xterm's cells. A glyph can occupy only part of a run.
    const written = Array.from(
      sealed(
        runs.map((r) => new Segment(r.text)),
        "plain",
        false,
      ),
      (s) => s.text,
    );
    const ends: number[] = [];
    let length = 0;
    for (const text of written) ends.push((length += text.length));
    let offset = 0,
      i = 0;
    const widths = runs.map(() => 0);
    // [LAW:one-source-of-truth] Walk the same occupied intervals as
    // xterm's translateToString. A widened cell owns its trailing column,
    // and a standalone mark consumes a buffer slot even at zero ink width.
    for (let column = 0; column < row.length; ) {
      const from = column;
      const cell = row.getCell(column)!;
      column += cell.getWidth() || 1;
      const text = cell.getChars();
      if (!text) continue;
      // DECAWM is off. Only the last column can be overwritten. Align its
      // final write from the right, since trailing wide characters may be
      // refused. No discarded write contributes a glyph or a hit target.
      if (from === cols - 1 && offset + text.length < length) offset = written.join("").lastIndexOf(text);
      while (offset >= ends[i]!) i++;
      const run = runs[i]!;
      line.push({ row: y, offset, from, to: column, text, run });
      offset += text.length;
      widths[i]! += column - from;
    }
    function place(groups: readonly (Cell | Fragment)[]) {
      let x = 0,
        run = 0;
      for (const group of groups) {
        const start = x;
        for (let n = 0; n < group.runs.length; n++) x += widths[run++]!;
        const rect = extent(y, start, x);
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
      const picture = pictureOfCells(
        cells.map((line) =>
          line.map((cell) => {
            const { run } = cell;
            return {
              ...cell,
              run: {
                ...run,
                fg: run.fg ?? foreground,
                bg: run.bg ?? (run.attrs.includes("reverse") ? background : undefined),
              },
            };
          }),
        ),
      );
      const bounds = new Map<Glyph, Rect>();
      for (const line of picture.lines)
        for (const glyph of line) bounds.set(glyph, extent(glyph.row, glyph.from, glyph.to));
      return { picture, bounds };
    },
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
