import type { Point } from "./description.js";

type Place = Point<symbol>;
// A binary64 coordinate has at most 53 significant bits. Use an integer
// grid fine enough to keep all of them, down to the smallest subnormal.
function bits(n: number) {
  if (Number.isInteger(n)) return 0;
  return Math.min(1074, 53 - Math.floor(Math.log2(Math.abs(n))));
}
export function precision({ x, y }: Place) {
  return Math.max(bits(x), bits(y));
}
export function integer(n: number, shift: number) {
  const own = bits(n);
  // Scale the significand before shifting to the common grid. A single
  // floating-point multiplier cannot span the full range of exponents.
  const mantissa =
    own > 1023 ? n * 2 ** 1023 * 2 ** (own - 1023) : n * 2 ** own;
  return BigInt(mantissa) << BigInt(shift - own);
}
// [LAW:one-source-of-truth] Orientation needs only the sign. A cut uses
// the magnitudes of the same determinant on a common scale.
function determinant(a: Place, b: Place, shift: number) {
  const x = integer(a.x, shift),
    y = integer(a.y, shift);
  const dx = integer(b.x, shift) - x,
    dy = integer(b.y, shift) - y;
  return (v: Place) =>
    dx * (integer(v.y, shift) - y) - dy * (integer(v.x, shift) - x);
}
export function turn(a: Place, b: Place, p: Place) {
  if (a.x === b.x) return Math.sign(a.x - p.x) * Math.sign(b.y - a.y);
  if (a.y === b.y) return Math.sign(p.y - a.y) * Math.sign(b.x - a.x);
  const shift = Math.max(precision(a), precision(b), precision(p));
  const cross = determinant(a, b, shift)(p);
  return cross < 0n ? -1 : cross > 0n ? 1 : 0;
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

// Interpolate a strict crossing once for both sides. Round only the final
// coordinates, even at a very shallow angle.
export function crossing<S extends symbol>(
  a: Point<S>,
  b: Point<S>,
  p: Point<S>,
  q: Point<S>,
): Point<S> {
  const shift = Math.max(
    precision(a),
    precision(b),
    precision(p),
    precision(q),
  );
  const side = determinant(a, b, shift);
  function distance(v: Point<S>) {
    const d = side(v);
    return d < 0n ? -d : d;
  }
  const u = distance(p),
    v = distance(q);
  const mix = (m: number, n: number) =>
    ratio(
      integer(m, shift) * v + integer(n, shift) * u,
      (u + v) << BigInt(shift),
    );
  return Object.freeze({ frame: a.frame, x: mix(p.x, q.x), y: mix(p.y, q.y) });
}
