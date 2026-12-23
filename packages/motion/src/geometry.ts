import { MotionError, type Vec } from "./contract.js";

export const pixelsPerMetre = 1000;
export type Triangle = readonly [Vec, Vec, Vec];

/** Sheet pixels to metres in the solver's local body frame. */
export function coordinates([u, v]: Vec, [w, h]: Vec, [left, right]: Vec): Vec {
  return [
    (u - ((left + right) * w) / 2) / pixelsPerMetre,
    (v - h / 2) / pixelsPerMetre,
  ];
}

// [LAW:types-are-the-program] A hit names what won it, not only where it
// landed. A point on an edge lies on two faces at once. The sheet face and
// the piece that won say which side of that edge the press belongs to.
/** Where a press landed on a sheet, in its CSS pixels. */
export interface Touch {
  readonly at: Vec;
  /** The index in the sheet's triangles of the face that won the hit. */
  readonly face: number;
  /** The piece that won the hit, as its interval of the sheet's width. */
  readonly piece: Vec;
}

/** A point on one piece of a control's material. */
export interface MaterialPoint<K> extends Touch {
  readonly key: K;
}

// [LAW:types-are-the-program] Material coordinates name a point of a piece
// apart from the sheet's current size. Along each axis it lies on an edge of
// the piece's frame, a cut or the sheet's own edge, or between them. An edge
// is the fraction it was made at, so a refit finds it by the very product
// `cut` computes. A point between keeps its sheet pixels and the size they
// were measured at: an axis the refit leaves alone scales by exactly 1, and
// a boundary of the material that stays put keeps the point on it.
type Axis =
  | { readonly edge: number }
  | { readonly px: number; readonly of: number };
export type MaterialCoordinates = readonly [Axis, Axis];

function axis(px: number, size: number, frame: Vec): Axis {
  const edge = frame.find((fraction) => fraction * size === px);
  return edge === undefined ? { px, of: size } : { edge };
}

/** Where a sheet point lies on the piece spanning `interval` of its width. */
export function materialCoordinates(
  [x, y]: Vec,
  [w, h]: Vec,
  interval: Vec,
): MaterialCoordinates {
  return [axis(x, w, interval), axis(y, h, [0, 1])];
}

/** The sheet point at the given material coordinates, at this size. */
export function sheetPoint(point: MaterialCoordinates, sizePx: Vec): Vec {
  const at = (a: Axis, size: number) =>
    "edge" in a ? a.edge * size : a.px * (size / a.of);
  return [at(point[0], sizePx[0]), at(point[1], sizePx[1])];
}

export interface Bounds {
  readonly originPx: Vec;
  readonly sizePx: Vec;
  /** Nonoverlapping triangles in local CSS pixels, with positive signed area. */
  readonly triangles: readonly Triangle[];
}

// [LAW:types-are-the-program] Membership precedes measurement. A
// clipped first admission has a key, even when it has never had a body.
export type Member<T> =
  | { readonly status: "clipped" }
  | { readonly status: "fitted"; readonly sheet: T };

// [LAW:one-way-deps] A solver can carry the host's ink with its geometry
// without taking a dependency on a canvas or an activation binding.
export interface MaterialFit<K, S extends Bounds> {
  readonly kind: "replace" | "refit";
  readonly members: ReadonlyMap<K, Member<S>>;
}

export interface Retired {
  readonly kind: "retired";
}

export function rectangle(
  x: number,
  y: number,
  w: number,
  h: number,
): Triangle[] {
  const a: Vec = [x, y],
    b: Vec = [x + w, y],
    c: Vec = [x + w, y + h],
    d: Vec = [x, y + h];
  return [
    [a, b, c],
    [a, c, d],
  ];
}

// [LAW:one-source-of-truth] An edge two faces share is one line, so it is
// one number: the side is measured from the edge's lesser end and only its
// sign follows the face's winding. Measured from each face's own start, the
// two roundings can both fall negative and open a hole along the edge.
function side(p: Vec, q: Vec, [px, py]: Vec) {
  const forward = p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]);
  const [[x, y], [u, v]] = forward ? [p, q] : [q, p];
  const measured = (u - x) * (py - y) - (v - y) * (px - x);
  return forward ? measured : -measured;
}

export function contains(triangles: readonly Triangle[], point: Vec) {
  return triangles.some(
    ([a, b, c]) =>
      side(a, b, point) >= 0 &&
      side(b, c, point) >= 0 &&
      side(c, a, point) >= 0,
  );
}

// [LAW:parse-dont-validate] A raycast chose this face and reports where it
// crossed as weights along a→b and a→c. Hold the point on that face, so a
// cut edge is the very number the cut produced, whatever the weights' noise.
// Which side of an edge owns the point is the face's to say, not the number's.
export function onFace(face: Triangle, [along, across]: Vec): Vec {
  const [a, b, c] = face;
  const s = Math.max(0, along),
    t = Math.max(0, across);
  const scale = Math.min(1, 1 / (s + t));
  const axis = (i: 0 | 1) => {
    const value = a[i] + scale * (s * (b[i] - a[i]) + t * (c[i] - a[i]));
    const ends = face.map((p) => p[i]);
    return Math.min(Math.max(value, Math.min(...ends)), Math.max(...ends));
  };
  return [axis(0), axis(1)];
}

// [LAW:one-source-of-truth] Clip the actual footprint to the material cut.
// Rapier and Three.js consume these same triangles, including partial joins.
function clip(input: readonly Vec[], x: number, keepRight: boolean) {
  const out: Vec[] = [];
  let a = input.at(-1)!;
  for (const b of input) {
    if ((a[0] < x && b[0] > x) || (b[0] < x && a[0] > x)) {
      // Two faces sharing this edge must cut it at the very same point, so
      // the crossing is found from the edge's left end, whatever the winding.
      const [p, q] = a[0] < b[0] ? [a, b] : [b, a];
      const t = (x - p[0]) / (q[0] - p[0]);
      out.push([x, p[1] + t * (q[1] - p[1])]);
    }
    if (keepRight ? b[0] >= x : b[0] <= x) out.push(b);
    a = b;
  }
  return out;
}

export interface Cut {
  readonly interval: Vec;
  readonly triangles: readonly Triangle[];
  /** The index in the sheet's triangles each triangle was clipped from. */
  readonly faces: readonly number[];
}

export function cut(bounds: Bounds, cuts: readonly number[]): Cut[] {
  if (
    !bounds.triangles.length ||
    !bounds.triangles.every((face) => side(...face) > 0)
  )
    throw new MotionError("Expected material with positive area");
  if (!cuts.length)
    return [
      {
        interval: [0, 1],
        triangles: bounds.triangles,
        faces: bounds.triangles.map((_, i) => i),
      },
    ];
  const width = bounds.sizePx[0];
  let left = 0;
  return [...cuts, 1].map((right) => {
    const triangles: Triangle[] = [];
    const faces: number[] = [];
    for (const [index, face] of bounds.triangles.entries()) {
      const loop = clip(clip(face, left * width, true), right * width, false);
      for (let i = 2; i < loop.length; i++) {
        const a = loop[0]!,
          b = loop[i - 1]!,
          c = loop[i]!;
        if (side(a, b, c) > 0) {
          triangles.push([a, b, c]);
          faces.push(index);
        }
      }
    }
    if (!triangles.length)
      throw new MotionError("A cut left a portion with no material");
    const part: Cut = { interval: [left, right], triangles, faces };
    left = right;
    return part;
  });
}

function sameShape(a: Bounds, b: Bounds) {
  return (
    a.sizePx[0] === b.sizePx[0] &&
    a.sizePx[1] === b.sizePx[1] &&
    a.triangles.length === b.triangles.length &&
    a.triangles.every((face, i) =>
      face.every(([x, y], j) => {
        const other = b.triangles[i]![j]!;
        return x === other[0] && y === other[1];
      }),
    )
  );
}

export function refit(a: Bounds, b: Bounds) {
  if (a === b) return "ink";
  if (!sameShape(a, b)) return "shape";
  return a.originPx.some((v, i) => v !== b.originPx[i]) ? "position" : "ink";
}
