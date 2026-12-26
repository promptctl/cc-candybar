import {
  MotionError,
  type Deformation,
  type Piece,
  type Vec,
} from "./contract.js";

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
/** The winning piece and point in the sheet's material coordinates. */
export interface Touch {
  readonly uv: Vec;
  /** The index in the sheet's triangles of the face that won the hit. */
  readonly face: number;
  /** The piece that won the hit, as its interval of the sheet's width. */
  readonly piece: Vec;
}

/** A point on one piece of a control's material. */
export interface MaterialPoint<K> extends Touch {
  readonly key: K;
  /** Unique solver portion identifier distinguishing 2D remnants and chips. */
  readonly partId: number;
  /** Admitted piece root identifier preserved on surviving attached remnants. */
  readonly pieceId: number;
  /** True only when the frontmost hit belongs to an operable fitted portion. */
  readonly interactive: boolean;
}

export function pointPx([u, v]: Vec, [w, h]: Vec): Vec {
  return [u * w, v * h];
}

export interface Bounds {
  readonly originPx: Vec;
  readonly sizePx: Vec;
  /** Layout dimensions in the units of the triangles. Defaults to CSS pixels. */
  readonly extent?: Vec;
  /** Nonoverlapping faces with positive signed area. */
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

export function indexAt(triangles: readonly Triangle[], point: Vec) {
  return triangles.findIndex(
    ([a, b, c]) =>
      side(a, b, point) >= 0 &&
      side(b, c, point) >= 0 &&
      side(c, a, point) >= 0,
  );
}

export function contains(triangles: readonly Triangle[], point: Vec) {
  return indexAt(triangles, point) >= 0;
}

// [LAW:one-source-of-truth] A solid sheet and the grid carrying it
// can divide the same material into different triangles.
export function faceAt(triangles: readonly Triangle[], point: Vec) {
  const i = indexAt(triangles, point);
  if (i < 0) throw new MotionError("A material point missed the sheet");
  return i;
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

// [LAW:one-source-of-truth] Clip any convex or simple polygon against the
// half-plane `nx * x + ny * y <= offset`, ordering shared edge crossings from
// the lexicographically lesser endpoint so adjacent faces never open a crack.
export function clipHalfPlane(
  input: readonly Vec[],
  nx: number,
  ny: number,
  offset: number,
): Vec[] {
  if (!input.length) return [];
  const out: Vec[] = [];
  let a = input.at(-1)!;
  let da = nx * a[0] + ny * a[1] - offset;
  for (const b of input) {
    const db = nx * b[0] + ny * b[1] - offset;
    if ((da < 0 && db > 0) || (db < 0 && da > 0)) {
      const aFirst = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
      const [p, q, dp, dq] = aFirst ? [a, b, da, db] : [b, a, db, da];
      const denom = dp - dq;
      const t = denom !== 0 ? dp / denom : 0.5;
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
    if (db <= 0) out.push(b);
    a = b;
    da = db;
  }
  return out;
}

// [LAW:one-source-of-truth] Intersect any convex polygon with a positively
// wound triangle by clipping against each edge oriented from its lesser
// endpoint so adjacent faces share identical crossings.
export function clipToTriangle(
  input: readonly Vec[],
  [a, b, c]: Triangle,
): readonly Vec[] {
  let cur = input;
  for (const [e0, e1] of [
    [a, b],
    [b, c],
    [c, a],
  ] as const) {
    const forward = e0[0] < e1[0] || (e0[0] === e1[0] && e0[1] < e1[1]);
    const [p, q] = forward ? [e0, e1] : [e1, e0];
    const nx = forward ? q[1] - p[1] : -(q[1] - p[1]);
    const ny = forward ? -(q[0] - p[0]) : q[0] - p[0];
    cur = clipHalfPlane(cur, nx, ny, nx * p[0] + ny * p[1]);
    if (cur.length < 3) return [];
  }
  return cur;
}

export function polygonSignedArea(loop: readonly Vec[]): number {
  if (loop.length < 3) return 0;
  let twice = 0;
  let a = loop.at(-1)!;
  for (const b of loop) {
    twice += a[0] * b[1] - a[1] * b[0];
    a = b;
  }
  return twice / 2;
}

export function dedupePolygonLoop(raw: readonly Vec[], eps = 1e-6): Vec[] {
  if (raw.length < 3) return [];
  const out: Vec[] = [];
  for (const pt of raw) {
    const prev = out.at(-1);
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > eps)
      out.push(pt);
  }
  while (
    out.length >= 2 &&
    Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) <= eps
  ) {
    out.pop();
  }
  return out.length >= 3 ? out : [];
}

export interface Cut {
  readonly interval: Vec;
  /** Coverage in sheet fractions, independent of its display size. */
  readonly uv: readonly Triangle[];
  /** The same faces in CSS pixels for the solver and renderer. */
  readonly triangles: readonly Triangle[];
  /** The index in the sheet's triangles each triangle was clipped from. */
  readonly faces: readonly number[];
}

// [LAW:one-way-deps] Keep sampled piece geometry below both portions and
// Three.js drawing so neither imports the solver loop.
export interface Fragment<K> {
  readonly cut: Cut;
  readonly pivotPx: Vec;
  readonly pose: Piece<K>;
  readonly partId: number;
  readonly pieceId: number;
  readonly surface?: {
    readonly worldPx: readonly Triangle[];
    readonly deformation: Deformation<K>;
  };
}

export interface MaterialSample<K, S extends Bounds> {
  readonly id?: symbol;
  readonly key: K;
  readonly sheet: S;
  readonly fragments: Array<Fragment<K>>;
}

// [LAW:one-source-of-truth] Measure physical surface area in square metres
// from the same non-overlapping triangles that fit mass and Three.js ink.
export function cutArea({ triangles }: Cut): number {
  let twicePx = 0;
  for (const [a, b, c] of triangles)
    twicePx += (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return twicePx / (2 * pixelsPerMetre * pixelsPerMetre);
}

// [LAW:one-source-of-truth] Sum exterior boundary length in metres by canceling
// shared internal triangulation diagonals so newly opened crack length equals
// half the perimeter gain across any split.
export function cutPerimeter({ triangles }: Cut): number {
  const quant = (v: number) => Math.round(v * 1e6);
  const edgeMap = new Map<
    string,
    { count: number; ax: number; ay: number; bx: number; by: number }
  >();
  for (const [a, b, c] of triangles) {
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const px = quant(p[0]),
        py = quant(p[1]);
      const qx = quant(q[0]),
        qy = quant(q[1]);
      if (px === qx && py === qy) continue;
      const forward = px < qx || (px === qx && py < qy);
      const id = forward
        ? `${px},${py}:${qx},${qy}`
        : `${qx},${qy}:${px},${py}`;
      const existing = edgeMap.get(id);
      if (existing) existing.count++;
      else
        edgeMap.set(id, {
          count: 1,
          ax: p[0],
          ay: p[1],
          bx: q[0],
          by: q[1],
        });
    }
  }
  let lengthPx = 0;
  for (const e of edgeMap.values()) {
    if (e.count === 1) lengthPx += Math.hypot(e.bx - e.ax, e.by - e.ay);
  }
  return lengthPx / pixelsPerMetre;
}

export function cut(bounds: Bounds, cuts: readonly number[]): Cut[] {
  if (
    !bounds.triangles.length ||
    !bounds.triangles.every((face) => side(...face) > 0)
  )
    throw new MotionError("Expected material with positive area");
  // [LAW:one-source-of-truth] Cut and test coverage in material space.
  // Scaling the display changes only the projection, never which side of
  // a row edge, join or cut a point lies on.
  const [w, h] = bounds.extent ?? bounds.sizePx;
  const unit = ([x, y]: Vec): Vec => [x / w, y / h];
  const source = bounds.triangles.map(
    ([a, b, c]): Triangle => [unit(a), unit(b), unit(c)],
  );
  const project = (p: Vec) => pointPx(p, bounds.sizePx);
  let left = 0;
  return [...cuts, 1].map((right) => {
    const uv: Triangle[] = [];
    const faces: number[] = [];
    for (const [index, face] of source.entries()) {
      const loop = cuts.length
        ? clip(clip(face, left, true), right, false)
        : face;
      for (let i = 2; i < loop.length; i++) {
        const a = loop[0]!,
          b = loop[i - 1]!,
          c = loop[i]!;
        if (side(a, b, c) > 0) {
          uv.push([a, b, c]);
          faces.push(index);
        }
      }
    }
    if (!uv.length)
      throw new MotionError("A cut left a portion with no material");
    const triangles = uv.map(
      ([a, b, c]): Triangle => [project(a), project(b), project(c)],
    );
    const part: Cut = { interval: [left, right], uv, triangles, faces };
    left = right;
    return part;
  });
}

function sameShape(a: Bounds, b: Bounds) {
  const extent = a.extent ?? a.sizePx,
    other = b.extent ?? b.sizePx;
  return (
    extent[0] === other[0] &&
    extent[1] === other[1] &&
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
