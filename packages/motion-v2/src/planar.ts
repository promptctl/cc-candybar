import {
  common,
  components,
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
type Place = Pick<Point<unknown>, "x" | "y"> & {
  readonly [precise]?: {
    readonly x: number;
    readonly y: number;
    readonly value: Coordinates;
  };
};
function retained(p: Place, x = p.x, y = p.y) {
  const data = p[precise];
  return data && x === data.x && y === data.y ? data : undefined;
}
// [LAW:locality-or-seam] One-axis consumers need neither the other coordinate
// nor knowledge of how a constructed position stores its precision.
export function abscissa(p: Place): Ratio {
  const x = p.x;
  if (!Number.isFinite(x)) throw RangeError("non-finite coordinate");
  const data = p[precise];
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
  return result;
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
  };
}

export function turn(a: Place, b: Place, p: Place) {
  if (!order("x", a, b)) return order("x", a, p) * order("y", b, a);
  if (!order("y", a, b)) return order("y", p, a) * order("x", b, a);
  const [x, y, z] = line(a, b),
    [u, v, w] = coordinates(p);
  return sign(x * u + y * v + z * w);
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
