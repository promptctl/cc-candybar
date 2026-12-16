// [LAW:one-source-of-truth] Key a choice by identity so regrouping or
// reordering its neighbours cannot change the seed it receives.
export function keyedSeed(seed: number, key: string): number {
  for (const char of key)
    seed = Math.imul(seed ^ char.codePointAt(0)!, 16777619);
  return seed >>> 0;
}

export function mixSeed(seed: number): number {
  let h = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}
