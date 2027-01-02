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
export type Ratio = readonly [numerator: bigint, denominator: bigint];

export function common(a: bigint, b: bigint) {
  if (a === b) return a;
  return (a / gcd(a, b)) * b;
}
export function gcd(a: bigint, b: bigint) {
  while (b !== 0n) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

export function product([a, b]: Ratio, [c, d]: Ratio): Ratio {
  return [a * c, b * d];
}

export function addRatios([a, b]: Ratio, [c, d]: Ratio): Ratio {
  const scale = common(b, d);
  return [a * (scale / b) + c * (scale / d), scale];
}

export function subtractRatios(a: Ratio, [b, c]: Ratio) {
  return addRatios(a, [-b, c]);
}

// Keep representable output separate from exact ordering. Both
// denominators are positive.
export function compareRatios([a, b]: Ratio, [c, d]: Ratio) {
  const change = a * d - c * b;
  return change < 0n ? -1 : change > 0n ? 1 : 0;
}
export function fraction(n: number): Ratio {
  if (!Number.isFinite(n)) throw RangeError("expected a finite factor");
  const shift = bits(n);
  return [integer(n, shift), 1n << BigInt(shift)] as const;
}
export function components(x: number, y: number) {
  const shift = Math.max(bits(x), bits(y));
  return [integer(x, shift), integer(y, shift), 1n << BigInt(shift)] as const;
}

export type Triple = readonly [bigint, bigint, bigint];

export function components3(x: number, y: number, z: number) {
  const shift = Math.max(bits(x), bits(y), bits(z));
  return {
    vector: [integer(x, shift), integer(y, shift), integer(z, shift)] as const,
    scale: 1n << BigInt(shift),
  };
}

export function cross([x, y, z]: Triple, [u, v, w]: Triple): Triple {
  return [y * w - z * v, z * u - x * w, x * v - y * u];
}

// A finite quotient can have two operands larger than Number.MAX_VALUE.
// Scale the result to at most 53 significant bits and round the ratio
// or its square root once, using the exact midpoint and ties to even.
function rounded(n: bigint, d: bigint, degree: 1 | 2) {
  if (!n) return 0;
  const difference = n.toString(2).length - d.toString(2).length;
  let power = Math.max(-1074, Math.floor(difference / degree) - 52);
  if (power > 0) d <<= BigInt(degree * power);
  else n <<= BigInt(-degree * power);
  if (power > -1074 && n < d << BigInt(degree * 52)) {
    n <<= BigInt(degree);
    power--;
  }
  const q = degree === 1 ? n / d : integerRoot(n / d);
  const midpoint = (2n * q + 1n) ** BigInt(degree) * d;
  const scaled = n << BigInt(degree);
  const above = scaled > midpoint || (scaled === midpoint && q % 2n === 1n);
  return Number(above ? q + 1n : q) * 2 ** power;
}

// At this scale a floating estimate is within one of the integer root.
function integerRoot(squared: bigint) {
  const q = BigInt(Math.floor(Math.sqrt(Number(squared))));
  if (q * q > squared) return q - 1n;
  if ((q + 1n) ** 2n <= squared) return q + 1n;
  return q;
}

/** The greatest integer whose square does not exceed n. */
export function squareRoot(n: bigint): bigint {
  if (n < 0n) throw RangeError("expected a nonnegative square");
  if (n < 2n) return n;
  let root = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  while (true) {
    const next = (root + n / root) >> 1n;
    if (next >= root) return root;
    root = next;
  }
}

/** Return the integer square root when it is exact, at any scale. */
export function exactSquareRoot(n: bigint): bigint | undefined {
  if (n < 0n) return undefined;
  const root = squareRoot(n);
  return root * root === n ? root : undefined;
}

export function ratio(n: bigint, d: bigint) {
  return n < 0n ? -rounded(-n, d, 1) : rounded(n, d, 1);
}

/** A shared weight for samples strictly between two finite bounds. */
export function interpolate(low: number, at: number, high: number) {
  const left = at - low;
  const right = high - at;
  // Interpolate from the nearer end. Subtracting a rounded fraction
  // from one could erase the contribution of the more distant end.
  const t = Math.min(left, right) / (high - low);
  return (a: number, b: number) => {
    if (a === b) return a;
    if (t >= 2 ** -1022 && ((a >= 0 && b >= 0) || (a <= 0 && b <= 0))) {
      const value = left <= right ? a + (b - a) * t : b + (a - b) * t;
      if (Math.abs(value) >= 2 ** -1022) return value;
    }
    // A span can overflow, a weight can underflow, or opposite signs
    // can cancel. Round the combined numerator only after division.
    const [lo, x, hi] = components3(low, at, high).vector;
    const [u, v, scale] = components(a, b);
    return ratio((hi - x) * u + (x - lo) * v, (hi - lo) * scale);
  };
}

export function rootRatio(n: bigint, d: bigint) {
  return rounded(n, d, 2);
}

export function divideBySquare(value: number, divisor: number) {
  if (value === 0) return 0;
  const squared = divisor * divisor;
  const quotient = value / squared;
  if (
    Number.isFinite(squared) &&
    squared >= 2 ** -1022 &&
    Number.isFinite(quotient) &&
    Math.abs(quotient) >= 2 ** -1022
  )
    return quotient;
  // Neither an underflowed square nor a rounded subnormal quotient is
  // suitable as an intermediate. Round the scaled rational once.
  const [n, d] = fraction(value);
  const [r, scale] = fraction(divisor);
  return ratio(n * scale ** 2n, d * r ** 2n);
}

// Sum in a common integer grid so neither intermediate overflow nor
// cancellation against the initial value can erase the result.
export function scaledSum(
  terms: readonly number[],
  divisor: number,
  initial: number,
) {
  let shift = Math.max(bits(initial), bits(divisor));
  for (const term of terms) shift = Math.max(shift, bits(term));
  let sum = 0n;
  for (const term of terms) sum += integer(term, shift);
  const factor = integer(divisor, shift);
  const grid = BigInt(shift);
  return ratio(
    (sum << grid) + integer(initial, shift) * factor,
    factor << grid,
  );
}

export function squaredLength(x: bigint, y: bigint) {
  return x * x + y * y;
}

// Compare the signed cosine without rounding a normalized vector or
// subtracting the original coordinates in floating point.
export function insideCone(dx: number, dy: number, minimum: number) {
  const [a, b] = components(dx, dy);
  const [cutoff, scale] = fraction(minimum);
  const bearing = squaredLength(a, b);
  return (p: bigint, q: bigint) => {
    if (!p && !q) return false;
    const dot = p * a + q * b;
    if (dot === 0n) return cutoff < 0n;
    if (dot > 0n !== cutoff >= 0n) return dot > 0n;
    const projected = (dot * scale) ** 2n;
    const required = cutoff ** 2n * bearing * squaredLength(p, q);
    return dot > 0n ? projected > required : projected < required;
  };
}

// The axis has nonzero length. Its coordinate scale cancels exactly.
// Round the magnitude only once, including when components oppose.
export function projection(x: number, y: number, dx: number, dy: number) {
  if (!dy) return dx < 0 ? -x : x;
  if (!dx) return dy < 0 ? -y : y;
  const [a, b] = components(dx, dy);
  const [u, v, scale] = components(x, y);
  const dot = u * a + v * b;
  const length = rootRatio(dot * dot, squaredLength(a, b) * scale * scale);
  return dot < 0n ? -length : length;
}

// Compare lengths on the same grid without rounding a distance at the boundary.
export function insideRadius(
  x: number,
  y: number,
  a: number,
  b: number,
  r: number,
) {
  const dx = x - a,
    dy = y - b;
  if (Math.abs(dx) > r || Math.abs(dy) > r) return false;
  const d = dx * dx + dy * dy,
    limit = r * r;
  // Two differences, squaring and addition. If rounding could decide the
  // strict inequality, compare the original binary coordinates exactly.
  if (
    limit >= 2 ** -1022 &&
    Number.isFinite(limit) &&
    Math.abs(d - limit) > 8 * Number.EPSILON * limit
  )
    return d < limit;
  const shift = Math.max(bits(x), bits(y), bits(a), bits(b), bits(r));
  const u = integer(x, shift) - integer(a, shift);
  const v = integer(y, shift) - integer(b, shift);
  const radius = integer(r, shift);
  return squaredLength(u, v) < radius * radius;
}
