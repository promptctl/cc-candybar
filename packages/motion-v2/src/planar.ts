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
// A binary64 coordinate has at most 53 significant bits. Use an integer
// grid fine enough to keep all of them, down to the smallest subnormal.
function bits(n: number) {
  if (Number.isInteger(n)) return 0;
  return Math.min(1074, 53 - Math.floor(Math.log2(Math.abs(n))));
}
function integer(n: number, shift: number) {
  const own = bits(n);
  // Scale the significand before shifting to the common grid. A single
  // floating-point multiplier cannot span the full range of exponents.
  const mantissa =
    own > 1023 ? n * 2 ** 1023 * 2 ** (own - 1023) : n * 2 ** own;
  return BigInt(mantissa) << BigInt(shift - own);
}
export function fraction(n: number) {
  if (!Number.isFinite(n)) throw RangeError("expected a finite factor");
  const shift = bits(n);
  return [integer(n, shift), 1n << BigInt(shift)] as const;
}
// A finite quotient can have two operands larger than Number.MAX_VALUE.
// Round once to the nearest binary64 significand, ties to even.
export function ratio(n: bigint, d: bigint): number {
  if (n < 0n) return -ratio(-n, d);
  if (!n) return 0;
  let power = Math.max(-1074, n.toString(2).length - d.toString(2).length - 52);
  if (power > 0) d <<= BigInt(power);
  else n <<= BigInt(-power);
  if (power > -1074 && n < d << 52n) {
    n *= 2n;
    power--;
  }
  const q = n / d,
    r = 2n * (n % d);
  const roundUp = r > d || (r === d && q % 2n === 1n);
  return Number(roundUp ? q + 1n : q) * 2 ** power;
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
  const record = retained(p);
  if (record) return record.value;
  const shift = Math.max(bits(p.x), bits(p.y));
  return [integer(p.x, shift), integer(p.y, shift), 1n << BigInt(shift)];
}
export function capture<S extends symbol>(frame: S, point: Place): Point<S> {
  const { x, y } = point;
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new RangeError("non-finite coordinate");
  const record = retained(point, x, y);
  const result = record ? { frame, x, y, [precise]: record } : { frame, x, y };
  return result;
}
export function constructed<S>(
  frame: S,
  x: bigint,
  y: bigint,
  z: bigint,
): Point<S> {
  const factor = gcd(gcd(x, y), z) * (z < 0n ? -1n : 1n);
  const value: Coordinates = Object.freeze([
    x / factor,
    y / factor,
    z / factor,
  ]);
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

export function scalePoint<F>(frame: F, p: Place, top: bigint, bottom: bigint) {
  const [x, y, z] = coordinates(p);
  const result = constructed(frame, x * top, y * top, z * bottom);
  if (!Number.isFinite(result.x) || !Number.isFinite(result.y))
    throw RangeError("unrepresentable coordinates");
  return result;
}

export function translate<F extends symbol>(
  frame: F,
  p: Place,
  offset: Place,
  direction: 1 | -1,
): Point<F> {
  if (!offset.x && !offset.y && !retained(offset)) return capture(frame, p);
  const [x, y, z] = coordinates(p),
    [u, v, w] = coordinates(offset);
  const d = BigInt(direction) * z;
  const result = constructed(frame, x * w + d * u, y * w + d * v, z * w);
  if (!Number.isFinite(result.x) || !Number.isFinite(result.y))
    throw RangeError("unrepresentable translation");
  return result;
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
