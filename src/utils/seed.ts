// [LAW:one-source-of-truth] Keep the established sequences reproducible.
// Settings mix one code point at a time. Noise phases and the site's
// cache keys have always mixed UTF-16 units, including both surrogate halves.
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

// [LAW:no-ambient-temporal-coupling] A piece's launch and approach
// can ask for named draws in any order.
export function draws(seed: number) {
  return (key: string) => seedFraction(mixSeed(keyedSeed(seed, key)));
}
