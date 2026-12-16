import { cellLen } from "@promptctl/rich-js";
import type { PanelPaint } from "../bar-window/page-engine.js";
import { partOf, type Part } from "./part.js";

export type PanelRun = PanelPaint["rows"][number]["runs"][number];

// [LAW:one-source-of-truth] Reverse swaps even the host's default colours.
export function runColors(run: PanelRun) {
  return run.attrs.includes("reverse")
    ? { color: run.bg ?? "Canvas", backgroundColor: run.fg ?? "CanvasText" }
    : {
        color: run.fg ?? "CanvasText",
        backgroundColor: run.bg ?? "transparent",
      };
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
    (run.underline !== undefined && !run.underlineColor) ||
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

export interface Glyph extends PaintedCell {
  readonly part?: Part;
  readonly ink?: string;
  readonly paper?: string;
}

interface Span {
  readonly row: number;
  readonly from: number;
  readonly to: number;
}
export interface Footprint {
  readonly glyphs: readonly Glyph[];
  readonly spans: readonly [Span, ...Span[]];
}

export interface Picture {
  readonly lines: ReadonlyArray<readonly Glyph[]>;
  readonly placements: ReadonlyMap<string, Footprint>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// [LAW:one-way-deps] The host supplies positions in one coordinate system.
// Motion can use terminal cells, DOM ranges or xterm's committed grid.
export interface MeasuredBar {
  readonly picture: Picture;
  readonly bounds: ReadonlyMap<Glyph, Readonly<Rect>>;
}

export function inCells(
  picture: Picture,
  extent: (row: number, from: number, to: number) => Rect = (y, x, to) => ({
    x,
    y,
    w: to - x,
    h: 1,
  }),
): MeasuredBar {
  const bounds = new Map<Glyph, Rect>();
  for (const line of picture.lines)
    for (const glyph of line) {
      const { from, to, row } = glyph;
      bounds.set(glyph, extent(row, from, to));
    }
  return { picture, bounds };
}

// [LAW:effects-at-boundaries] The draw and its receipts retain the runs.
// Only a consumer of geometry pays for expanding them into graphemes.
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
): Picture {
  const placements = new Map<
    string,
    { glyphs: Glyph[]; spans: [Span, ...Span[]] }
  >();
  function occupy(key: string, glyph: Glyph) {
    const { row, from, to } = glyph;
    const placement = placements.get(key);
    if (!placement) {
      placements.set(key, { glyphs: [glyph], spans: [{ row, from, to }] });
      return;
    }
    placement.glyphs.push(glyph);
    const { spans } = placement;
    const prior = spans.at(-1);
    if (prior?.row === row && prior.to === from)
      spans[spans.length - 1] = { row, from: prior.from, to };
    else spans.push({ row, from, to });
  }

  const lines = cells.map((line) =>
    line.map((cell) => {
      const { run, text, from, to } = cell;
      const part = partOf(run);
      const { color, backgroundColor } = runColors(run);
      const paper =
        backgroundColor === "transparent" ? undefined : backgroundColor;
      const ink = run.attrs.includes("conceal")
        ? undefined
        : text.trim()
          ? color
          : run.underline && run.underlineColor
            ? run.underlineColor
            : needsCurrentColor(run)
              ? color
              : undefined;
      const glyph = { ...cell, part, ink, paper };
      // A zero-width styling fragment keeps its ink, link and DOM range,
      // but it cannot claim a cell or keep a hidden placement alive.
      if (to === from) return glyph;
      if (part?.kind === "body") occupy(part.key, glyph);
      if (part?.kind === "join") {
        if (part.left) occupy(part.left, glyph);
        if (part.right && part.right !== part.left) occupy(part.right, glyph);
      }
      return glyph;
    }),
  );
  return { lines, placements };
}

// [LAW:types-are-the-program] A surviving placement can move and resize in one draw.
export type Change =
  | { kind: "added"; key: string; after: Footprint }
  | { kind: "removed"; key: string; before: Footprint }
  | {
      kind: "retained";
      key: string;
      before: Footprint;
      after: Footprint;
      moved: boolean;
      resized: boolean;
    };

// [LAW:domain-language] A translation preserves the shape of every wrapped
// interval. A colour or link change can split a run without changing either.
export function comparePictures(before: Picture, after: Picture): Change[] {
  const changes: Change[] = [];
  for (const [key, old] of before.placements) {
    const next = after.placements.get(key);
    if (!next) {
      changes.push({ kind: "removed", key, before: old });
      continue;
    }
    const dx = next.spans[0].from - old.spans[0].from;
    const dy = next.spans[0].row - old.spans[0].row;
    const resized =
      old.spans.length !== next.spans.length ||
      old.spans.some((span, i) => {
        const other = next.spans[i]!;
        return (
          span.row + dy !== other.row ||
          span.from + dx !== other.from ||
          span.to + dx !== other.to
        );
      });
    changes.push({
      kind: "retained",
      key,
      before: old,
      after: next,
      moved: dx !== 0 || dy !== 0,
      resized,
    });
  }
  for (const [key, added] of after.placements)
    if (!before.placements.has(key))
      changes.push({ kind: "added", key, after: added });
  return changes;
}
