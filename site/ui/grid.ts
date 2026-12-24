import type { Terminal } from "@xterm/xterm";
import type { Projection } from "../../src/window-app/impact";
import type { Cell, Display, Fragment } from "../guide-api";
import { snapshot } from "./snapshot";
import { sealed, Segment } from "@promptctl/rich-js";
import {
  pictureOfCells,
  inPixels,
  type PaintedCell,
  type Rect,
} from "../../src/render/picture";

// Offscreen, xterm can resize the buffer before it redraws the rows.
// Measure one row directly so its height never mixes the two frames.
export function rowHeight(grid: HTMLElement) {
  return grid.querySelector(".xterm-rows > div")!.getBoundingClientRect().height;
}

// [LAW:one-source-of-truth] Read xterm's committed cell widths. A UTF-16
// offset in a run is not a screen column (emoji, wide and combining text).
export function hitMap(term: Terminal, grid: HTMLElement, display: Display, first: number, displayed: () => boolean) {
  const buffer = term.buffer.active;
  const box = grid.getBoundingClientRect();
  const parent = grid.closest<HTMLElement>(".agent-shell")!;
  const pane = parent.getBoundingClientRect();
  const cols = term.cols;
  const width = box.width / cols;
  const height = rowHeight(grid);
  const top = first + buffer.baseY - buffer.viewportY;
  const boxes = new Map<Cell | Fragment, { left: number; width: number; top: number; height: number }>();
  const visible = Math.max(0, Math.min(display.lines.length, term.rows - top));
  const cells: PaintedCell[][] = [];
  const palette = term.options.theme;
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
    // [LAW:one-source-of-truth] ANSI may drop a soft hyphen or an
    // extender between runs. Index the UTF-16 offsets the encoder emits.
    const owners: number[] = [];
    const written = sealed(runs.map(r => new Segment(r.text)), "plain", false);
    // With autowrap off a narrow character can overwrite the rightmost
    // cell. A later wide character is refused and cannot own that cell.
    const edge = row.getCell(cols - 1)!;
    const last = edge.getWidth() === 1 ? edge.getChars().codePointAt(0) : undefined;
    let finalWrite: number | undefined;
    let index = 0;
    for (const { text } of written) {
      for (let pos = 0; pos < text.length; pos++) {
        // [LAW:effects-at-boundaries] xterm's UTF-32 decoder consumes
        // byte-order marks anywhere in a write, even inside a styled run.
        if (text.charCodeAt(pos) === 0xfeff) continue;
        if (last !== undefined && text.codePointAt(pos) === last) finalWrite = owners.length;
        owners.push(index);
      }
      index++;
    }
    const spans: Array<{ from: number; to: number } | undefined> = [];
    // [LAW:effects-at-boundaries] The buffer exposes both the characters
    // and the column interval of a cell. A blank buffer slot has no author.
    let offset = 0;
    for (let column = 0; column < row.length; ) {
      const from = column;
      const cell = row.getCell(column)!;
      column += cell.getWidth() || 1;
      const text = cell.getChars();
      if (!text) continue;
      const start = from === cols - 1 && last !== undefined ? finalWrite : offset;
      const i = start === undefined ? undefined : owners[start];
      if (i === undefined)
        throw new Error(`No fitted run for xterm row ${y}, column ${from}`);
      // [LAW:one-source-of-truth] A cell xterm painted in its default colour
      // (SGR 39 or 49) took that colour from the active theme, so the run's
      // colour is left unset and the measured picture reads the theme too.
      const source = runs[i]!;
      const fg = cell.isFgDefault() ? undefined : source.fg;
      const bg = cell.isBgDefault() ? undefined : source.bg;
      const run = fg === source.fg && bg === source.bg ? source : { ...source, fg, bg };
      line.push({ row: y, offset, from, to: column, text, run });
      offset += text.length;
      spans[i] = { from: spans[i]?.from ?? from, to: column };
    }
    // [LAW:single-enforcer] A refused wide write can leave a hole before
    // the last cell. Both click and Inspect targets use buffer coordinates.
    function place(groups: readonly (Cell | Fragment)[]) {
      let run = 0;
      for (const group of groups) {
        let start, end = 0;
        for (const _ of group.runs) {
          const span = spans[run++];
          if (!span) continue;
          start ??= span.from;
          end = span.to;
        }
        if (start === undefined) continue;
        const rect = extent(y, start, end);
        boxes.set(group, { left: rect.x, width: rect.w, top: rect.y, height: rect.h });
      }
    }
    place(display.lines[y]!);
    place(display.fragments[y]!);
  }
  function measure() {
    return inPixels(pictureOfCells(cells, palette), ({ row, from, to }) => extent(row, from, to));
  }
  // [LAW:one-source-of-truth] A newer presentation may already own the
  // DOM rows by the time a listener on the previous drawing runs.
  function project(): Projection | undefined {
    if (!displayed()) return;
    const native = grid.querySelector<HTMLElement>(".xterm-rows")!;
    const rows = native.cloneNode(false) as HTMLElement;
    const element = grid.ownerDocument.createElement("div");
    element.className = term.element!.className;
    for (let y = top; y < top + visible; y++) rows.append(native.children[y]!.cloneNode(true));
    element.append(rows);
    return { picture: measure(), element };
  }
  return {
    display,
    // [LAW:single-enforcer] Projection and input must both belong to the
    // displayed grid. A single live renderer can supply many such grids.
    current: () => displayed() && display.current(),
    visible,
    top,
    // [LAW:types-are-the-program] Reserved window rows have no xterm ink.
    ...(display.window
      ? { renderer: "web" as const, cells: undefined }
      : { renderer: "juiced" as const, cells: { measure, project, boxes } }),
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
export const createViewport = () => snapshot<HitMap | null>(null);
export type Viewport = ReturnType<typeof createViewport>;
