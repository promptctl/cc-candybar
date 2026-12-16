import { cellLen } from "@promptctl/rich-js";
import type { PanelPaint, PanelRun } from "../bar-window/page-engine.js";
import { partOf, type Part } from "./part.js";

// [LAW:one-source-of-truth] The panel draws an underline exactly when
// the fitted run specifies its style, including under a blank cell.
export const isUnderlined = (run: PanelRun) => run.underline !== undefined;

interface Palette {
  readonly foreground?: string;
  readonly background?: string;
}

// [LAW:one-source-of-truth] Reverse swaps even the host's default colours.
export function runColors(run: PanelRun, palette?: Palette) {
  const ink = run.fg ?? palette?.foreground ?? "CanvasText";
  return run.attrs.includes("reverse")
    ? { color: run.bg ?? palette?.background ?? "Canvas", backgroundColor: ink }
    : { color: ink, backgroundColor: run.bg ?? "transparent" };
}

// The decorations CSS draws in currentColor.
const CURRENT_COLOR_ATTRS: ReadonlySet<PanelRun["attrs"][number]> = new Set([
  "strike",
  "overline",
  "frame",
  "encircle",
]);

export function needsCurrentColor(run: PanelRun): boolean {
  return (
    (isUnderlined(run) && !run.underlineColor) ||
    run.attrs.some((attr) => CURRENT_COLOR_ATTRS.has(attr))
  );
}

// [LAW:one-source-of-truth] Use the same cluster boundaries for WebKit
// painting and motion. Each styled run owns its own WebKit slots, even
// when an adjacent run would change its grapheme boundaries.
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const clusters = (text: string) => segmenter.segment(text);

export interface PaintedCell {
  readonly row: number;
  // UTF-16 within this physical line, for DOM ranges and terminal buffers.
  readonly offset: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly run: PanelRun;
}

// [LAW:types-are-the-program] A measured glyph carries its own bounds.
// There is no separate table of coordinates that can omit a glyph.
export interface Glyph extends PaintedCell {
  readonly part?: Part;
  readonly ink?: string;
  readonly paper?: string;
  readonly box: Readonly<Rect>;
}

export interface Picture {
  readonly units: "cells" | "pixels";
  readonly lines: ReadonlyArray<readonly Glyph[]>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// [LAW:single-enforcer] A gap has a position but obstructs no paint.
// A standalone accent can have ink and a DOM extent without a terminal column.
export const solid = ({ ink, paper, box }: Glyph): boolean =>
  (ink !== undefined || paper !== undefined) && box.w > 0 && box.h > 0;

// [LAW:carrying-cost] Expand fitted runs only for a consumer of geometry.
export function pictureOf(rows: PanelPaint["rows"]): Picture {
  return pictureOfCells(
    rows.map(({ runs }, row) => {
      let offset = 0,
        from = 0;
      const line: PaintedCell[] = [];
      for (const run of runs) {
        for (const { segment: text } of clusters(run.text)) {
          const to = from + cellLen(text);
          line.push({ row, offset, from, to, text, run });
          from = to;
          offset += text.length;
        }
      }
      return line;
    }),
  );
}

// [LAW:one-source-of-truth] A host that has its own cell buffer supplies
// the glyphs that survived presentation, including partial clusters.
export function pictureOfCells(
  cells: ReadonlyArray<readonly PaintedCell[]>,
  palette?: Palette,
): Picture {
  const lines = cells.map((line) =>
    line.map((cell) => {
      const { run, text, from, to } = cell;
      const part = partOf(run);
      const { color, backgroundColor } = runColors(run, palette);
      const paper =
        backgroundColor === "transparent" ? undefined : backgroundColor;
      const ink = run.attrs.includes("conceal")
        ? undefined
        : text.trim()
          ? color
          : isUnderlined(run) && run.underlineColor
            ? run.underlineColor
            : needsCurrentColor(run)
              ? color
              : undefined;
      return {
        ...cell,
        part,
        ink,
        paper,
        box: { x: from, y: cell.row, w: to - from, h: 1 },
      };
    }),
  );
  return { lines, units: "cells" };
}

// [LAW:effects-at-boundaries] All display coordinates come from the host.
// Keep the underlying column and text offsets for inspection and glyph effects.
export function inPixels(
  picture: Picture,
  extent: (glyph: Glyph) => Rect,
): Picture {
  return {
    units: "pixels",
    lines: picture.lines.map((line) =>
      line.map((glyph) => ({ ...glyph, box: extent(glyph) })),
    ),
  };
}
