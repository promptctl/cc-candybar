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

/**
 * A point on one piece of a control's material, in its sheet's CSS pixels.
 * The piece is named by the start of its interval.
 */
export interface MaterialPoint<K> {
  readonly key: K;
  readonly portion: number;
  readonly at: Vec;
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

function side([x, y]: Vec, [u, v]: Vec, [px, py]: Vec) {
  return (u - x) * (py - y) - (v - y) * (px - x);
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
// Pieces are half-open like the cells they carry: a face's far edge belongs
// to its neighbor, so the point stays just inside it.
export function onFace(face: Triangle, [along, across]: Vec): Vec {
  const [a, b, c] = face;
  const s = Math.max(0, along),
    t = Math.max(0, across);
  const scale = Math.min(1, 1 / (s + t));
  const axis = (i: 0 | 1) => {
    const value = a[i] + scale * (s * (b[i] - a[i]) + t * (c[i] - a[i]));
    const ends = face.map((p) => p[i]);
    const far = Math.max(...ends);
    const inside = far - Math.abs(far) * Number.EPSILON;
    return Math.min(Math.max(value, Math.min(...ends)), inside);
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
      const t = (x - a[0]) / (b[0] - a[0]);
      out.push([x, a[1] + t * (b[1] - a[1])]);
    }
    if (keepRight ? b[0] >= x : b[0] <= x) out.push(b);
    a = b;
  }
  return out;
}

export interface Cut {
  readonly interval: Vec;
  readonly triangles: readonly Triangle[];
}

export function cut(bounds: Bounds, cuts: readonly number[]): Cut[] {
  if (
    !bounds.triangles.length ||
    !bounds.triangles.every((face) => side(...face) > 0)
  )
    throw new MotionError("Expected material with positive area");
  if (!cuts.length) return [{ interval: [0, 1], triangles: bounds.triangles }];
  const width = bounds.sizePx[0];
  let left = 0;
  return [...cuts, 1].map((right) => {
    const triangles: Triangle[] = [];
    for (const face of bounds.triangles) {
      const loop = clip(clip(face, left * width, true), right * width, false);
      for (let i = 2; i < loop.length; i++) {
        const a = loop[0]!,
          b = loop[i - 1]!,
          c = loop[i]!;
        if (side(a, b, c) > 0) triangles.push([a, b, c]);
      }
    }
    if (!triangles.length)
      throw new MotionError("A cut left a portion with no material");
    const part: Cut = { interval: [left, right], triangles };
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
