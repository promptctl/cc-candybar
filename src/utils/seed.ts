// [LAW:one-source-of-truth] Preserve both established sequences. An astral
// character contributes one code point to a setting seed and two UTF-16
// code units to noise phases and cache keys.
const fnvStep = (hash: number, unit: number) =>
  Math.imul(hash ^ unit, 0x01000193);

export function seedByCodePoint(seed: number, key: string): number {
  for (let i = 0; i < key.length; i++) {
    const point = key.codePointAt(i)!;
    seed = fnvStep(seed, point);
    if (point > 0xffff) i++;
  }
  return seed >>> 0;
}

export function hashUtf16(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++)
    hash = fnvStep(hash, text.charCodeAt(i));
  return hash >>> 0;
}

export function mixSeed(seed: number): number {
  let h = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}

// Rich's effects use a unit fraction of the unsigned 32-bit seed.
export const seedFraction = (seed: number): number => seed / 2 ** 32;

// [LAW:one-source-of-truth] The one reduction of a mixed seed to an index in
// [0, count): any fix to its distribution lands at every draw.
export function seedIndex(seed: number, count: number): number {
  if (!(Number.isInteger(count) && count > 0))
    throw new RangeError(`Expected a positive integer count, got ${count}`);
  return mixSeed(seed) % count;
}

// [LAW:no-ambient-temporal-coupling] A piece's launch and approach
// can ask for named draws in any order.
export function draws(seed: number) {
  return (key: string) => seedFraction(mixSeed(seedByCodePoint(seed, key)));
}
