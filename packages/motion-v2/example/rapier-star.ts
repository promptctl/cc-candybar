import type { createTimedWorld } from "@promptctl/candymotion";
import {
  assembly,
  type Body,
  type loadRapier,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

export const centre = (local: BodyId) => ({ frame: { local }, x: 0, y: 0 });
export function star<W extends symbol>(
  world: ReturnType<typeof createTimedWorld<W>>,
  rapier: Awaited<ReturnType<typeof loadRapier>>,
  extra: readonly Body[] = [],
) {
  const half = (x: number): Body => ({
    id: Symbol(),
    x,
    y: 0,
    motion: { kind: "dynamic", density: 1 },
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  });
  const left = half(-0.5),
    right = half(0.5);
  const [state, port] = result(
    world.edit((d) =>
      assembly(d, rapier, {
        gravity: { x: 0, y: 0 },
        solverIterations: 16,
        bodies: [left, right, ...extra],
      }),
    ),
  );
  const read = () => result(world.read(state));
  const initial = read();
  const cyan = initial.member(left.id)!,
    amber = initial.member(right.id)!;
  const key = Symbol("seam");
  result(
    world.set(state, {
      key,
      kind: "fasten",
      angle: 0,
      contacts: false,
      a: { ...centre(cyan), x: 0.5 },
      b: { ...centre(amber), x: -0.5 },
    }),
  );
  const seam = read().connection(key)!;
  return { world, state, port, cyan, amber, seam, read };
}
