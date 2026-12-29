import { cellLen, graphemes } from "@promptctl/rich-js";
import type { PanelFrame } from "../bar-window/panel-protocol.js";
import { partOf, type FittedRun, type Part, type WithParts } from "./part.js";
import { blank } from "./row-marks.js";

// [LAW:locality-or-seam] Both hosts use the shared protocol's resolved
// colours and attributes. In memory a run can also identify its placement.
export type PanelRow = WithParts<PanelFrame["rows"][number]>;
export type PanelRun = PanelRow["runs"][number];

// [LAW:parse-dont-validate] The panel wire carries run identities as text.
// Restore the same fitted occurrences that the native WebKit view uses.
export function panelPart(run: PanelRun): Part | undefined {
  const fitted = partOf(run);
  if (fitted) return fitted;
  const { body, left, right } = run;
  if (body !== undefined) return { kind: "body", key: body };
  if (left !== undefined) return { kind: "join", left, right };
  if (right !== undefined) return { kind: "join", right };
  return undefined;
}

// [LAW:types-are-the-program] Geometry reads the shared paint while each
// presentation keeps its own original run, including its action metadata.
type PaintedRun = Pick<
  PanelRun,
  "text" | "fg" | "bg" | "underline" | "underlineColor"
> &
  Partial<Pick<PanelRun, "attrs">> &
  FittedRun;

// [LAW:one-source-of-truth] The panel draws an underline exactly when
// the fitted run specifies its style, including under a blank cell, and the
// run is not concealed: conceal hides every mark of the cell, and an
// underline with its own colour would otherwise survive the transparent ink.
export const isUnderlined = (run: PaintedRun) =>
  run.underline !== undefined && !run.attrs?.includes("conceal");

interface Palette {
  readonly foreground?: string;
  readonly background?: string;
}

// [LAW:one-source-of-truth] Reverse swaps even the host's default colours.
export function runColors(run: PaintedRun, palette?: Palette) {
  const ink = run.fg ?? palette?.foreground ?? "CanvasText";
  return run.attrs?.includes("reverse")
    ? { color: run.bg ?? palette?.background ?? "Canvas", backgroundColor: ink }
    : { color: ink, backgroundColor: run.bg };
}

// [LAW:one-source-of-truth] One mapping colours a span for both the fitted
// DOM and a later sampled paint of it. It always names a background, so a
// paint clears the one before it.
export function cssColors(run: PaintedRun) {
  const { color, backgroundColor } = runColors(run);
  return { color, backgroundColor: backgroundColor ?? "transparent" };
}

// The decorations CSS draws in currentColor.
const CURRENT_COLOR_ATTRS: ReadonlySet<PanelRun["attrs"][number]> = new Set([
  "strike",
  "overline",
  "frame",
  "encircle",
]);

export function needsCurrentColor(run: PaintedRun): boolean {
  return (
    (isUnderlined(run) && !run.underlineColor) ||
    (run.attrs?.some((attr) => CURRENT_COLOR_ATTRS.has(attr)) ?? false)
  );
}

export interface PaintedCell<R extends PaintedRun = PaintedRun> {
  readonly row: number;
  // UTF-16 within this physical line, for DOM ranges and terminal buffers.
  readonly offset: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly run: R;
}

// [LAW:types-are-the-program] A measured glyph carries its own bounds.
// There is no separate table of coordinates that can omit a glyph.
export interface Glyph<
  R extends PaintedRun = PaintedRun,
> extends PaintedCell<R> {
  // [LAW:one-source-of-truth] Pixel measurement changes the box, so paint
  // follows the fitted glyph's identity through a projection.
  readonly id: object;
  readonly part?: Part;
  // [LAW:one-source-of-truth] A cursor can subsequently occupy a blank.
  // Its foreground survives even when there's currently no visible ink.
  readonly foreground: string;
  readonly ink?: string;
  readonly paper?: string;
  readonly box: Readonly<Rect>;
}

// [LAW:types-are-the-program] A transition takes its units from the
// outgoing surface. The other host projects into that space before pairing.
export type Units = "cells" | "pixels";
export interface Picture<
  U extends Units = Units,
  R extends PaintedRun = PaintedRun,
> {
  readonly units: U;
  readonly lines: ReadonlyArray<ReadonlyArray<Glyph<R>>>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Point = Readonly<Pick<Rect, "x" | "y">>;
export const center = (b: Rect): Point => ({
  x: b.x + b.w / 2,
  y: b.y + b.h / 2,
});

// [LAW:single-enforcer] A gap has a position but obstructs no paint.
// A standalone accent can have ink and a DOM extent without a terminal column.
export const solid = ({ ink, paper, box }: Glyph): boolean =>
  (ink !== undefined || paper !== undefined) && box.w > 0 && box.h > 0;

// [LAW:carrying-cost] Expand fitted runs only for a consumer of geometry.
export function pictureOf<R extends PaintedRun>(
  rows: ReadonlyArray<{ readonly runs: readonly R[] }>,
  palette?: Palette,
): Picture<"cells", R> {
  return pictureOfCells(
    rows.map(({ runs }, row) => {
      let offset = 0,
        from = 0;
      const line: Array<PaintedCell<R>> = [];
      for (const run of runs) {
        // [LAW:one-source-of-truth] Preserve the boundaries rich-js fitted
        // per styled run, including independently addressable prepends.
        for (const text of graphemes(run.text)) {
          const to = from + cellLen(text);
          line.push({ row, offset, from, to, text, run });
          from = to;
          offset += text.length;
        }
      }
      return line;
    }),
    palette,
  );
}

// [LAW:one-source-of-truth] A host that has its own cell buffer supplies
// the glyphs that survived presentation, including partial clusters.
export function pictureOfCells<R extends PaintedRun>(
  cells: ReadonlyArray<ReadonlyArray<PaintedCell<R>>>,
  palette?: Palette,
): Picture<"cells", R> {
  const lines = cells.map((line) =>
    line.map((cell) => {
      const { run, text, from, to } = cell;
      const part = partOf(run);
      const { color, backgroundColor: paper } = runColors(run, palette);
      const ink = run.attrs?.includes("conceal")
        ? undefined
        : !blank(text)
          ? color
          : isUnderlined(run) && run.underlineColor
            ? run.underlineColor
            : needsCurrentColor(run)
              ? color
              : undefined;
      return {
        ...cell,
        id: {},
        part,
        foreground: color,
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
export function inPixels<R extends PaintedRun>(
  picture: Picture<Units, R>,
  extent: (glyph: Glyph<R>) => Rect,
): Picture<"pixels", R> {
  return {
    units: "pixels",
    lines: picture.lines.map((line) =>
      line.map((glyph) => ({ ...glyph, box: extent(glyph) })),
    ),
  };
}
