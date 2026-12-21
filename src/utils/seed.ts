// [LAW:one-source-of-truth] exception: two FNV-1a walks over one step, kept
// so established sequences stay reproducible. Settings mix one code point at a
// time (keyedSeed); noise phases and the site's cache keys mix UTF-16 units,
// both surrogate halves included (textHash). A key with an astral character
// seeds differently under each, so a caller keeps the walk it started with.
const fnvStep = (hash: number, unit: number) =>
  Math.imul(hash ^ unit, 0x01000193);

export function keyedSeed(seed: number, key: string): number {
  for (const char of key) seed = fnvStep(seed, char.codePointAt(0)!);
  return seed >>> 0;
}

export function textHash(text: string): number {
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
  return (key: string) => seedFraction(mixSeed(keyedSeed(seed, key)));
}
