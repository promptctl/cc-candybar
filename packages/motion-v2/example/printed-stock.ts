import type { FontPatch, InkVertex } from "@promptctl/candymotion";

export const vertex = (x: number, y: number): InkVertex => ({
  x,
  y,
  u: x,
  v: y,
});
export function triangle(a: InkVertex, b: InkVertex, c: InkVertex): FontPatch {
  return { artwork: "printed ink", vertices: [a, b, c] };
}

export interface PrintedPatch {
  readonly identity: symbol;
  readonly plate: number;
  readonly x: number;
  readonly y: number;
  readonly ink: readonly FontPatch[];
}

function printed(count: number, shift: number): PrintedPatch[] {
  const patches: PrintedPatch[] = [];
  for (let i = 0; i < count; i++) {
    const plate = i % 24,
      slot = Math.floor(i / 24);
    const x = (slot % 45) * 2,
      y = Math.floor(slot / 45) * 2;
    const a = vertex(0.25 + shift, 0.25),
      b = vertex(1.75 + shift, 0.25);
    const c = vertex(1.75 + shift, 1.75),
      d = vertex(0.25 + shift, 1.75);
    patches.push({
      identity: Symbol(`plate ${plate} print ${slot}`),
      plate,
      x,
      y,
      ink: [triangle(a, b, c), triangle(a, c, d)],
    });
  }
  return patches;
}

export function printedStock() {
  // Seed 813 permutes the supplied placement order while preserving each
  // patch's independent identity and retained lifetime.
  let seed = 813;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const sets = [printed(2704, 0), printed(2704, 0.5)];
  for (const set of sets)
    for (let plate = 0; plate < 24; plate++) {
      const indices = set.flatMap((p, i) => (p.plate === plate ? [i] : []));
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1)),
          a = indices[i]!,
          b = indices[j]!;
        const left = set[a]!,
          right = set[b]!;
        set[a] = { ...left, x: right.x, y: right.y };
        set[b] = { ...right, x: left.x, y: left.y };
      }
    }

  return sets;
}
