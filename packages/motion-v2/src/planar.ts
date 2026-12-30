import { components, ratio } from "./binary.js";
import type { Point } from "./description.js";

// [LAW:one-source-of-truth] A provider and a reader may use different
// package instances. Carry the value through ordinary point copies.
const precise = Symbol.for("@promptctl/candymotion/point");
type Place = Point<unknown> & {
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
// [LAW:one-source-of-truth] A constructed point may have no exact binary
// coordinates. Keep the common denominator on that immutable value so a
// later cut, query or measurement still sees the intersection it came from.
type Coordinates = readonly [bigint, bigint, bigint];

export function common(a: bigint, b: bigint) {
  if (a === b) return a;
  return (a / gcd(a, b)) * b;
}
function gcd(a: bigint, b: bigint) {
  while (b !== 0n) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

export function coordinates(p: Place): Coordinates {
  const { x, y } = p;
  return retained(p, x, y)?.value ?? components(x, y);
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
function cross([x, y, z]: Coordinates, [u, v, w]: Coordinates): Coordinates {
  return [y * w - z * v, z * u - x * w, x * v - y * u];
}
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
