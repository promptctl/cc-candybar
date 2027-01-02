import type { Attempt } from "./drive-load.js";
import {
  createTimedWorld,
  type Assembly,
  type Receiving,
  type InputAt,
} from "@promptctl/candymotion";
import {
  assembly,
  loadRapier,
  type Body,
  type Assembly as RigidAssembly,
  type BodyId,
  type BodyImpulse,
  type BodyForce,
  type Actuation,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

export const R = await loadRapier();
export const rectangle: Body = {
  id: Symbol("box"),
  x: 7,
  y: 3,
  motion: { kind: "dynamic", density: 1 },
  shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
};
export function setup(
  bodies: RigidAssembly["bodies"] = [rectangle],
  ms = 10,
  fork = R,
  solverIterations?: number,
) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: ms });
  const [state, port] = result(
    w.edit((d) =>
      assembly(d, fork, { gravity: { x: 0, y: 0 }, bodies, solverIterations }),
    ),
  );
  const read = () => result(w.read(state));
  const id = read().member(bodies[0]!.id)!;
  const pose = () => read().get(id)!;
  return { w, state, port, read, id, pose };
}
export function impulse(id: BodyId, at: BodyImpulse["at"], x = 1): BodyImpulse {
  return {
    target: { id, accepts: "N s" },
    at,
    x: { unit: "N s", value: x },
    y: { unit: "N s", value: 0 },
  };
}
export function force(id: BodyId, at: BodyForce["at"], x = 4): BodyForce {
  return {
    target: { id, accepts: "N" },
    at,
    x: { unit: "N", value: x },
    y: { unit: "N", value: 0 },
  };
}
export { captureLoad as copy } from "@promptctl/candymotion/rapier";

export function deliver<W extends symbol, Id extends symbol>(
  d: Pick<Assembly<W, true>, "contribute">,
  port: Receiving<W, Actuation>,
  source: string,
  attempt: InputAt<W, Attempt<Id, Actuation> | undefined, "current">,
) {
  return d.contribute(
    port,
    { source, decide: () => "once" },
    (value: Actuation) => value,
    [0],
    [attempt],
    (p) => p!.request,
    (value) => value,
  );
}

export function expect(value: number, expected: number) {
  if (!(Math.abs(value - expected) < 0.00001))
    throw Error(`Expected ${expected}, got ${value}`);
}
