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
export function components(x: number, y: number) {
  const shift = Math.max(bits(x), bits(y));
  return [integer(x, shift), integer(y, shift), 1n << BigInt(shift)] as const;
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

export function ratio(n: bigint, d: bigint) {
  return n < 0n ? -rounded(-n, d, 1) : rounded(n, d, 1);
}

export function rootRatio(n: bigint, d: bigint) {
  return rounded(n, d, 2);
}
