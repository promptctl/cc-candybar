import { cellLen, graphemes } from "@promptctl/rich-js";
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

export interface Glyph {
  readonly row: number;
  // UTF-16 within this physical line, for DOM ranges and terminal buffers.
  readonly offset: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly run: PanelRun;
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
  readonly spans: readonly Span[];
}

export interface Picture {
  readonly lines: ReadonlyArray<readonly Glyph[]>;
  readonly placements: ReadonlyMap<string, Footprint>;
}

// [LAW:effects-at-boundaries] The draw and its receipts retain the runs.
// Only a consumer of geometry pays for expanding them into graphemes.
export function pictureOf(rows: PanelPaint["rows"]): Picture {
  const placements = new Map<string, { glyphs: Glyph[]; spans: Span[] }>();
  function occupy(key: string, glyph: Glyph) {
    let placement = placements.get(key);
    if (!placement) {
      placement = { glyphs: [], spans: [] };
      placements.set(key, placement);
    }
    placement.glyphs.push(glyph);
    const { spans } = placement;
    const prior = spans.at(-1);
    const { row, from, to } = glyph;
    if (prior?.row === row && prior.to === from)
      spans[spans.length - 1] = { row, from: prior.from, to };
    else spans.push({ row, from, to });
  }

  const lines = rows.map(({ runs }, row) => {
    const line: Glyph[] = [];
    let offset = 0,
      from = 0;
    for (const run of runs) {
      const part = partOf(run);
      const { color, backgroundColor } = runColors(run);
      const paper =
        backgroundColor === "transparent" ? undefined : backgroundColor;
      const hidden = run.attrs.includes("conceal");
      const decorated =
        run.underline ||
        run.attrs.some(
          (a) =>
            a === "overline" ||
            a === "strike" ||
            a === "frame" ||
            a === "encircle",
        );
      for (const text of graphemes(run.text)) {
        const to = from + cellLen(text);
        // A padded space can have solid paper, a line of ink or neither.
        const ink = !hidden && (decorated || text.trim()) ? color : undefined;
        const glyph = { row, offset, from, to, text, run, part, ink, paper };
        line.push(glyph);
        if (part?.kind === "body") occupy(part.key, glyph);
        if (part?.kind === "join") {
          if (part.left) occupy(part.left, glyph);
          if (part.right && part.right !== part.left) occupy(part.right, glyph);
        }
        from = to;
        offset += text.length;
      }
    }
    return line;
  });
  return { lines, placements };
}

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
    const dx = next.spans[0]!.from - old.spans[0]!.from;
    const dy = next.spans[0]!.row - old.spans[0]!.row;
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
