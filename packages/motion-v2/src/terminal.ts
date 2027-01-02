import { sampleTexture, type TextureCoordinate } from "./texture.js";
import { fraction } from "./binary.js";
import {
  capture,
  coordinates,
  linearCombination,
  order,
  turn,
} from "./planar.js";
import { observeRejectedPromise } from "./operation.js";
import type { Span } from "./coverage.js";

// [LAW:types-are-the-program] A source span owns its action; ink never does.
export interface TextSpan extends Span {
  readonly action: symbol | undefined;
}
export interface TextCluster extends Span {
  readonly text: string;
}
export interface InkVertex extends TextureCoordinate {
  readonly x: number;
  readonly y: number;
}
export interface FontPatch {
  readonly vertices: readonly [InkVertex, InkVertex, InkVertex];
  readonly artwork: string;
}
export interface ShapedCluster extends Span {
  readonly font: string;
  readonly advance: number;
  /** Coordinates are pixels relative to the baseline, with y increasing down. */
  readonly patches: readonly FontPatch[];
}
export interface FontRun {
  readonly requestedFont: string;
  readonly ascent: number;
  readonly descent: number;
  readonly clusters: readonly ShapedCluster[];
}
export type TextDirection = "left-to-right" | "right-to-left";
export interface TerminalFont {
  /** The full text supplies context for shaping each logical cluster.
   * An omitted direction means left-to-right. */
  shape(
    text: string,
    clusters: readonly TextCluster[],
    direction?: TextDirection,
  ): FontRun;
}
export interface CellGrid {
  readonly columns: number;
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
  readonly direction?: TextDirection;
  readonly wrap?: boolean;
  readonly cells: (cluster: TextCluster) => number;
}
export interface InkBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface PlacedCluster extends Span {
  readonly text: string;
  readonly action: symbol | undefined;
  readonly column: number;
  readonly row: number;
  readonly columns: number;
  readonly baseline: number;
  readonly advance: number;
  readonly shaping: {
    readonly start: number;
    readonly end: number;
    readonly advance: number;
  };
  readonly font: string;
  readonly bounds: InkBounds | undefined;
  readonly patches: readonly FontPatch[];
}
export interface CellLayout {
  readonly requestedFont: string;
  readonly ascent: number;
  readonly descent: number;
  readonly clusters: readonly PlacedCluster[];
}

function finite(n: number) {
  if (!Number.isFinite(n)) throw RangeError("expected finite terminal metrics");
  return n;
}
function positive(n: number) {
  if (!(finite(n) > 0)) throw RangeError("expected positive cell dimensions");
  return n;
}
function integer(n: number) {
  if (!Number.isSafeInteger(n) || n < 1)
    throw RangeError("expected positive cell count");
  return n;
}
function vertex(p: InkVertex): InkVertex {
  return Object.freeze({
    ...capture(undefined, p),
    u: finite(p.u),
    v: finite(p.v),
  });
}
// A packed font may lend the same row for each of the three indices.
function inkVertices(vertices: FontPatch["vertices"]): FontPatch["vertices"] {
  return [vertex(vertices[0]), vertex(vertices[1]), vertex(vertices[2])];
}
// Use one fraction of the original edge for both ink and position. Keep the
// constructed position so later clips and samples see the same boundary.
function intersection(
  a: InkVertex,
  b: InkVertex,
  axis: "x" | "y",
  edge: number,
): InkVertex {
  const k = axis === "x" ? 0 : 1;
  const [n, d] = fraction(edge);
  const start = coordinates(a),
    end = coordinates(b);
  const left = (end[k] * d - n * end[2]) * start[2];
  const right = (n * start[2] - start[k] * d) * end[2];
  const total = left + right;
  const blend = (p: { x: number; y: number }, q: { x: number; y: number }) =>
    linearCombination(undefined, p, [left, total], q, [right, total]);
  const uv = blend({ x: a.u, y: a.v }, { x: b.u, y: b.v });
  return Object.freeze({ ...blend(a, b), u: uv.x, v: uv.y });
}
// [LAW:locality-or-seam] Clip positions and their artwork coordinates together.
function clip(
  poly: readonly InkVertex[],
  axis: "x" | "y",
  edge: number,
  sign: number,
) {
  const out: InkVertex[] = [];
  if (!poly.length) return out;
  const wall = { x: edge, y: edge };
  let a = poly[poly.length - 1]!;
  for (const b of poly) {
    const da = sign * order(axis, a, wall),
      db = sign * order(axis, b, wall);
    if (da * db < 0) out.push(intersection(a, b, axis, edge));
    if (db >= 0) out.push(b);
    a = b;
  }
  return out;
}
function clipped(
  patch: FontPatch,
  x: number,
  y: number,
  w: number,
  h: number,
  baseline: number,
  origin: number,
) {
  let poly = patch.vertices.map((p) =>
    vertex({ ...p, x: p.x + origin, y: p.y + baseline }),
  );
  poly = clip(
    clip(clip(clip(poly, "x", x, 1), "x", x + w, -1), "y", y, 1),
    "y",
    y + h,
    -1,
  );
  const out: FontPatch[] = [];
  for (let i = 1; i + 1 < poly.length; i++) {
    const a = poly[0]!,
      b = poly[i]!,
      c = poly[i + 1]!;
    if (turn(a, b, c))
      out.push(
        Object.freeze({
          artwork: patch.artwork,
          vertices: Object.freeze([a, b, c] as const),
        }),
      );
  }
  return out;
}
function bounds(patches: readonly FontPatch[]): InkBounds | undefined {
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const p of patches)
    for (const v of p.vertices) {
      x = Math.min(x, v.x);
      y = Math.min(y, v.y);
      right = Math.max(right, v.x);
      bottom = Math.max(bottom, v.y);
    }
  return x === Infinity
    ? undefined
    : Object.freeze({ x, y, width: right - x, height: bottom - y });
}

// Only this boundary knows the provider's storage lifetime. A usable
// synchronous run may carry unrelated metadata, including a "then" property.
function captureRun(shaped: FontRun) {
  if (observeRejectedPromise(shaped))
    throw TypeError("expected a synchronous font run");
  const requestedFont = shaped.requestedFont,
    ascent = finite(shaped.ascent),
    descent = finite(shaped.descent);
  if (ascent < 0 || descent < 0) throw RangeError("negative font metrics");
  const byStart = new Map<number, ShapedCluster>();
  // Consume each provider row before advancing a potentially borrowed iterator.
  for (const g of shaped.clusters) {
    const { start, end, font: face, advance, patches } = g;
    if (byStart.has(start) || !Number.isFinite(advance) || advance < 0)
      throw RangeError("invalid shaped cluster");
    const owned: FontPatch[] = [];
    const length = patches.length;
    if (!Number.isSafeInteger(length) || length < 0)
      throw RangeError("invalid patch count");
    for (let index = 0; index < length; index++) {
      const { artwork, vertices } = patches[index]!;
      owned.push({
        artwork,
        vertices: inkVertices(vertices),
      });
    }
    byStart.set(start, {
      start,
      end,
      font: face,
      advance,
      patches: owned,
    });
  }
  return { requestedFont, ascent, descent, byStart };
}

/** Lay out logical graphemes on cells. Pixel ink is clipped to its allocation. */
export function fitCells(
  text: string,
  spans: readonly TextSpan[],
  grid: CellGrid,
  font: TerminalFont,
): CellLayout {
  const columns = integer(grid.columns),
    width = positive(grid.width),
    height = positive(grid.height);
  const baseline = finite(grid.baseline);
  if (baseline < 0 || baseline > height)
    throw RangeError("baseline outside cell");
  const clusters = Object.freeze(
    Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
      ({ segment, index }) =>
        Object.freeze({
          text: segment,
          start: index,
          end: index + segment.length,
        }),
    ),
  );
  const actions = new Map<number, symbol | undefined>();
  let cursor = 0,
    i = 0;
  for (const s of spans) {
    const { start, end, action } = s;
    if (
      start !== cursor ||
      !Number.isSafeInteger(end) ||
      end <= start ||
      end > text.length
    )
      throw RangeError("semantic spans must partition the text");
    while (i < clusters.length && clusters[i]!.start < end) {
      const c = clusters[i++]!;
      if (c.end > end) throw RangeError("semantic span splits a grapheme");
      actions.set(c.start, action);
    }
    cursor = end;
  }
  if (cursor !== text.length || i !== clusters.length)
    throw RangeError("semantic spans must cover the text");
  const direction = grid.direction ?? "left-to-right";
  const { requestedFont, ascent, descent, byStart } = captureRun(
    font.shape(text, clusters, direction),
  );
  let column = 0,
    row = 0;
  const allocations = clusters.map((c) => {
    const count = integer(grid.cells(c));
    if (count > columns) throw RangeError("cluster exceeds row");
    if (column + count > columns) {
      if (grid.wrap === false)
        throw RangeError("text exceeds the unwrapped row");
      column = 0;
      row++;
    }
    const visualColumn =
      direction === "right-to-left" ? columns - column - count : column;
    const allocation = { ...c, column: visualColumn, row, columns: count };
    column += count;
    return allocation;
  });
  const placed: PlacedCluster[] = [];
  let used = 0;
  for (let first = 0; first < allocations.length; ) {
    const start = allocations[first]!.start;
    const g = byStart.get(start);
    if (!g || !Number.isSafeInteger(g.end) || g.end <= start)
      throw RangeError("foreign shaped cluster");
    let last = first,
      count = 0;
    while (last < allocations.length && allocations[last]!.end <= g.end) {
      count += allocations[last++]!.columns;
    }
    if (last === first || allocations[last - 1]!.end !== g.end)
      throw RangeError("shaped cluster splits a grapheme");
    const shaping = Object.freeze({ start, end: g.end, advance: g.advance });
    let offset = 0;
    for (let j = first; j < last; j++) {
      const c = allocations[j]!;
      const x = c.column * width,
        y = c.row * height,
        line = y + baseline;
      // A ligature spans logical cells. Clip each cell from the same shaped
      // artwork, preserving the source action even across a line break.
      const inkOffset =
        direction === "right-to-left" ? count - offset - c.columns : offset;
      const patches = Object.freeze(
        g.patches.flatMap((p) =>
          clipped(
            p,
            x,
            y,
            c.columns * width,
            height,
            line,
            x - inkOffset * width,
          ),
        ),
      );
      placed.push(
        Object.freeze({
          ...c,
          action: actions.get(c.start),
          baseline: line,
          advance: g.advance * (c.columns / count),
          shaping,
          font: g.font,
          bounds: bounds(patches),
          patches,
        }),
      );
      offset += c.columns;
    }
    used++;
    first = last;
  }
  if (used !== byStart.size) throw RangeError("foreign shaped cluster");
  return Object.freeze({
    requestedFont,
    ascent,
    descent,
    clusters: Object.freeze(placed),
  });
}

/** Interpolate the artwork coordinates of a particular triangle, including its edges. */
export function sampleInkPatch(
  patch: FontPatch,
  ...at: [point: Pick<InkVertex, "x" | "y">] | [x: number, y: number]
) {
  const point =
    at.length === 1
      ? capture(undefined, at[0])
      : { x: finite(at[0]), y: finite(at[1]) };
  const uv = sampleTexture(inkVertices(patch.vertices), point);
  return uv && Object.freeze({ artwork: patch.artwork, ...uv });
}

/** Find the logical sources of ink at a displayed pixel. Shared edges can
 * belong to more than one cluster, and a cluster can contain many patches. */
export function cellSourcesAt(
  layout: CellLayout,
  x: number,
  y: number,
): readonly TextSpan[] {
  finite(x);
  finite(y);
  const sources: TextSpan[] = [];
  for (const cluster of layout.clusters) {
    const b = cluster.bounds;
    // Compare extents using the same subtraction that measured them. Adding
    // a rounded width back to its origin can exclude the actual endpoint.
    if (!b || x < b.x || x - b.x > b.width || y < b.y || y - b.y > b.height)
      continue;
    if (cluster.patches.some((p) => sampleInkPatch(p, x, y)))
      sources.push(
        Object.freeze({
          start: cluster.start,
          end: cluster.end,
          action: cluster.action,
        }),
      );
  }
  return Object.freeze(sources);
}
