import {
  common,
  components,
  components3,
  cross,
  fraction,
  gcd,
  ratio,
  type Ratio,
  type Triple as Coordinates,
} from "./binary.js";
import type { Point } from "./description.js";

// [LAW:one-source-of-truth] A provider and a reader may use different
// package instances. Carry the value through ordinary point copies.
const precise = Symbol.for("@promptctl/candymotion/point");
export type Place = Pick<Point<unknown>, "x" | "y"> & {
  readonly [precise]?: {
    readonly x: number;
    readonly y: number;
    readonly value: Coordinates;
  };
};
function retained(p: Place, x = p.x, y = p.y) {
  const data = precise in p ? p[precise] : undefined;
  return data && x === data.x && y === data.y ? data : undefined;
}
// [LAW:locality-or-seam] One-axis consumers need neither the other coordinate
// nor knowledge of how a constructed position stores its precision.
export function abscissa(p: Place): Ratio {
  const x = p.x;
  if (!Number.isFinite(x)) throw RangeError("non-finite coordinate");
  const data = precise in p ? p[precise] : undefined;
  return data && x === data.x ? [data.value[0], data.value[2]] : fraction(x);
}
// [LAW:one-source-of-truth] A constructed point may have no exact binary
// coordinates. Keep the common denominator on that immutable value so a
// later cut, query or measurement still sees the intersection it came from.
export function coordinates(p: Place): Coordinates {
  const { x, y } = p;
  return retained(p, x, y)?.value ?? components(x, y);
}
export function displacement(
  [ox, oy, oz]: Coordinates,
  [px, py, pz]: Coordinates,
): Coordinates {
  const scale = common(pz, oz);
  const a = scale / pz;
  const b = scale / oz;
  return [px * a - ox * b, py * a - oy * b, scale];
}
export function capture<S>(frame: S, point: Place): Point<S> {
  const { x, y } = point;
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new RangeError("non-finite coordinate");
  const record = retained(point, x, y);
  const result = record ? { frame, x, y, [precise]: record } : { frame, x, y };
  return Object.freeze(result);
}
function reduced(x: bigint, y: bigint, z: bigint): Coordinates {
  const factor = gcd(gcd(x, y), z) * (z < 0n ? -1n : 1n);
  return [x / factor, y / factor, z / factor];
}

export function pointKey(point: Place) {
  return reduced(...coordinates(point)).join("/");
}

export function constructed<S>(
  frame: S,
  x: bigint,
  y: bigint,
  z: bigint,
): Point<S> {
  const value = Object.freeze(reduced(x, y, z));
  const point = {
    frame,
    x: ratio(value[0], value[2]),
    y: ratio(value[1], value[2]),
  };
  return Object.freeze({
    ...point,
    [precise]: Object.freeze({ x: point.x, y: point.y, value }),
  });
}

function sign(n: bigint) {
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}
export function order(axis: "x" | "y", a: Place, b: Place) {
  if (a[axis] !== b[axis]) return Math.sign(a[axis] - b[axis]);
  if (a === b || (!retained(a) && !retained(b))) return 0;
  const u = coordinates(a),
    v = coordinates(b),
    i = axis === "x" ? 0 : 1;
  return sign(u[i] * v[2] - v[i] * u[2]);
}

// Put vertices on the nonpositive side. A shared tangent vertex then
// makes an even number of crossings, regardless of edge order.
export function halfOpenCrossing(a: number | bigint, b: number | bigint) {
  return Number(a <= 0) - Number(b <= 0);
}

export function compare(a: Place, b: Place) {
  return order("y", a, b) || order("x", a, b);
}

// Lines and points both use homogeneous coordinates. The cross product
// joins two points into a line or intersects two lines at a point.
const line = (a: Place, b: Place) => cross(coordinates(a), coordinates(b));

// The first two line coefficients form its left normal. Divide by
// their maximum magnitude before converting, independent of world offset.
export function rightNormal(a: Place, b: Place) {
  const [u, v] = line(a, b);
  const x = u < 0n ? -u : u,
    y = v < 0n ? -v : v;
  const scale = x > y ? x : y;
  const dx = ratio(-u, scale),
    dy = ratio(-v, scale);
  const length = Math.hypot(dx, dy);
  return { x: dx / length, y: dy / length };
}

// Sweep across a seam. Normalize by a rational factor so every point
// along the same cut has exactly the same first coordinate. Both pieces
// use the direction towards +x (or +y on a vertical cut).
export function across(a: Place, b: Place) {
  const [u, v] =
    (order("x", a, b) || order("y", a, b)) < 0 ? line(a, b) : line(b, a);
  const n = u < 0n ? -u : u;
  const scale = n > v ? n : v;
  const x = ratio(u, scale),
    y = ratio(v, scale);
  const frame: symbol = Symbol("cut coordinates");
  return {
    frame,
    length: Math.hypot(x, y),
    angle: Math.atan2(-x, y),
    project(p: Place) {
      const [i, j, k] = coordinates(p);
      return constructed(frame, u * i + v * j, -v * i + u * j, k * scale);
    },
    unproject<F>(destination: F, p: Place) {
      const [i, j, k] = coordinates(p);
      return constructed(
        destination,
        (u * i - v * j) * scale,
        (v * i + u * j) * scale,
        k * (u * u + v * v),
      );
    },
  };
}

// For 8 fractional bits and at most 16 whole bits, edge differences
// take 25 significant bits, products 50 and their difference at most 51.
// All three edge tests are exact here. No snapping or tolerance is involved.
function onGrid(p: Place) {
  return (
    !(precise in p && p[precise]) &&
    Math.abs(p.x) <= 65536 &&
    Math.abs(p.y) <= 65536 &&
    Number.isInteger(p.x * 256) &&
    Number.isInteger(p.y * 256)
  );
}
function signedArea(a: Place, b: Place, c: Place) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function determinant(a: Coordinates, b: Coordinates, c: Coordinates) {
  const [x, y, z] = cross(a, b);
  return x * c[0] + y * c[1] + z * c[2];
}

type Interpolate = (a: number, b: number, c: number) => number;

// [LAW:one-source-of-truth] Retain the area ratios until the whole
// attribute has been combined. Rounding each weight can move a texture
// coordinate across a threshold even when the final value is exact.
function blend(u: bigint, v: bigint, w: bigint): Interpolate {
  return (a, b, c) => {
    const {
      vector: [x, y, z],
      scale,
    } = components3(a, b, c);
    return ratio(u * x + v * y + w * z, (u + v + w) * scale);
  };
}

/** Interpolation inside a closed triangle, including shared edges. */
export function barycentric(
  a: Place,
  b: Place,
  c: Place,
  p: Place,
): Interpolate | undefined {
  if (onGrid(a) && onGrid(b) && onGrid(c) && onGrid(p)) {
    const total = signedArea(a, b, c);
    if (!total) return;
    const sign = Math.sign(total);
    const u = sign * signedArea(p, b, c),
      v = sign * signedArea(a, p, c),
      w = sign * signedArea(a, b, p);
    if (u < 0 || v < 0 || w < 0) return;
    // These areas are exact multiples of 1/256². A unit texture
    // rectangle needs only a sum of a subset and a single division.
    return (x, y, z) => {
      if ((x === 0 || x === 1) && (y === 0 || y === 1) && (z === 0 || z === 1))
        return (u * x + v * y + w * z) / Math.abs(total);
      return blend(BigInt(u * 65536), BigInt(v * 65536), BigInt(w * 65536))(
        x,
        y,
        z,
      );
    };
  }
  // Each homogeneous determinant omits one denominator. Restore it
  // before testing orientation and combining the three areas.
  const A = coordinates(a),
    B = coordinates(b),
    C = coordinates(c),
    P = coordinates(p);
  const u = determinant(P, B, C) * A[2],
    v = determinant(A, P, C) * B[2],
    w = determinant(A, B, P) * C[2];
  if (!(u || v || w)) return;
  if (u <= 0n && v <= 0n && w <= 0n) return blend(-u, -v, -w);
  if (u >= 0n && v >= 0n && w >= 0n) return blend(u, v, w);
  return undefined;
}

/** Signed homogeneous distance to the directed edge, positive on the left. */
export function leftOf(a: Place, b: Place) {
  const [x, y, z] = line(a, b);
  return (p: Place) => {
    const [u, v, w] = coordinates(p);
    return x * u + y * v + z * w;
  };
}

// [LAW:one-source-of-truth] A face edge and a site bisector both cut
// convex polygons. Keep exact weights until constructing the crossing.
export function clip<S extends symbol>(
  polygon: Array<Point<S>>,
  side: (point: Point<S>) => bigint,
) {
  if (polygon.length < 3) return [];
  const kept: Array<Point<S>> = [];
  let a = polygon.at(-1)!,
    left = side(a);
  for (const b of polygon) {
    const right = side(b);
    if ((left < 0n && right > 0n) || (left > 0n && right < 0n)) {
      const [x, y, z] = coordinates(a),
        [u, v, w] = coordinates(b);
      kept.push(
        constructed(
          a.frame,
          left * u - right * x,
          left * v - right * y,
          left * w - right * z,
        ),
      );
    }
    if (right >= 0n) kept.push(b);
    a = b;
    left = right;
  }
  return kept;
}

export function turn(a: Place, b: Place, p: Place) {
  if (!order("x", a, b)) return order("x", a, p) * order("y", b, a);
  if (!order("y", a, b)) return order("y", p, a) * order("x", b, a);
  return sign(determinant(coordinates(a), coordinates(b), coordinates(p)));
}
export function between(a: Place, b: Place, point: Place) {
  return (
    order("x", a, point) * order("x", b, point) <= 0 &&
    order("y", a, point) * order("y", b, point) <= 0
  );
}

export function onWall(a: Place, b: Place, point: Place) {
  return between(a, b, point) && !turn(a, b, point);
}

// Rounded coordinates can prune only a strict gap. Overlapping estimates
// still need exact orientation and finite segment bounds.
export function rangesApart(a: number, b: number, c: number, d: number) {
  return Math.max(a, b) < Math.min(c, d) || Math.max(c, d) < Math.min(a, b);
}

// [LAW:single-enforcer] Validating a contour and combining two contours
// ask the same exact segment question. A crossing point need only be
// constructed for a caller that uses the intersection coordinates.
export function segmentMeeting<P extends Place>(a: P, b: P, c: P, d: P) {
  if (rangesApart(a.x, b.x, c.x, d.x) || rangesApart(a.y, b.y, c.y, d.y))
    return undefined;
  const s = turn(a, b, c),
    t = turn(a, b, d);
  if (s * t > 0) return undefined;
  const u = turn(c, d, a),
    v = turn(c, d, b);
  if (u * v > 0) return undefined;
  if (s * t < 0 && u * v < 0) return "crossing";

  const points: P[] = [];
  if (!s && between(a, b, c)) points.push(c);
  if (!t && between(a, b, d)) points.push(d);
  if (!u && between(c, d, a) && points.every((p) => compare(a, p)))
    points.push(a);
  if (!v && between(c, d, b) && points.every((p) => compare(b, p)))
    points.push(b);
  return points.length ? points : undefined;
}

export function crossing<S extends symbol>(
  a: Point<S>,
  b: Point<S>,
  p: Point<S>,
  q: Point<S>,
) {
  return constructed(a.frame, ...cross(line(a, b), line(p, q)));
}

type Weight = readonly [numerator: bigint, denominator: bigint];

// Only the requested point has to fit the destination coordinates.
// An affine term may exceed that range before adding the other term.
export function linearCombination<F>(
  frame: F,
  p: Place,
  [a, b]: Weight,
  q: Place,
  [c, d]: Weight,
): Point<F> {
  const [x, y, z] = coordinates(p);
  const [u, v, w] = coordinates(q);
  const left = b * z;
  const right = d * w;
  const scale = common(left, right);
  const m = a * (scale / left);
  const n = c * (scale / right);
  const result = constructed(frame, x * m + u * n, y * m + v * n, scale);
  if (!Number.isFinite(result.x) || !Number.isFinite(result.y))
    throw new RangeError("unrepresentable coordinate transform");
  return result;
}

// Ordinary field samples only need the numeric offset. Material queries
// may compare two transformed positions after their displayed values agree.
export function rotatedOffset<F>(
  frame: F,
  origin: Place,
  point: Place,
  { cos, sin }: { readonly cos: number; readonly sin: number },
): Point<F> {
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;
  const x = dx * cos - dy * sin;
  const y = dx * sin + dy * cos;
  if (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    !retained(origin) &&
    !retained(point)
  )
    return { frame, x, y };

  return exactRotatedOffset(frame, origin, point, { cos, sin }, "forward");
}

export function exactRotatedOffset<F>(
  frame: F,
  origin: Place,
  point: Place,
  { cos, sin }: { readonly cos: number; readonly sin: number },
  direction: "forward" | "inverse",
): Point<F> {
  const [u, v, scale] = displacement(coordinates(origin), coordinates(point));
  const [c, s, axesScale] = components(cos, sin);
  // The represented sine and cosine need not have unit length. Invert
  // the same basis so an endpoint on the rim stays on the rim.
  if (direction === "inverse")
    return constructed(
      frame,
      (u * c + v * s) * axesScale,
      (v * c - u * s) * axesScale,
      scale * (c * c + s * s),
    );
  return constructed(frame, u * c - v * s, u * s + v * c, scale * axesScale);
}

// [LAW:single-enforcer] Placing a reading on a finite span has one exact
// affine law. Clamp to its original retained endpoints outside the span.
export function pointAlong<F>(
  start: Point<F>,
  end: Point<F>,
  [along, length]: Ratio,
): Point<F> {
  if (along <= 0n) return start;
  if (along >= length) return end;
  return linearCombination(start.frame, start, [length - along, length], end, [
    along,
    length,
  ]);
}

export function translate<F extends symbol>(
  frame: F,
  p: Place,
  offset: Place,
  direction: 1 | -1,
): Point<F> {
  if (!offset.x && !offset.y && !retained(offset)) return capture(frame, p);
  return linearCombination(frame, p, [1n, 1n], offset, [BigInt(direction), 1n]);
}

export function vertical<S extends symbol>(
  a: Point<S>,
  b: Point<S>,
  through: Point<S>,
) {
  if (!order("x", a, through)) return a;
  if (!order("x", b, through)) return b;
  const [x, , z] = coordinates(through);
  return constructed(a.frame, ...cross(line(a, b), [z, 0n, -x]));
}
