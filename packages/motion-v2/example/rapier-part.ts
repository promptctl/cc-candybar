import { pair, outline } from "./rapier-pair.js";
export { impacts, type PartPicture } from "./rapier-pair.js";
import { scene } from "./pictures.js";
import {
  createTimedWorld,
  cut,
  plateFrame,
  centroid,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type Body,
  type BodyId,
  type BodyImpulse,
} from "@promptctl/candymotion/rapier";
import { at, plate } from "./plate.js";
import { step } from "./drive.js";
import { result } from "./result.js";
const region = cut(plate, at(2, 0), at(2, 1)).find(
  (p) => centroid(p.region).x > 2,
)!.region;
export const local = plateFrame(region, 1);
const spot = at(3.5, 2);
export const mark = local.metres(spot);
export const part = {
  id: Symbol("piece"),
  x: 0,
  y: 4.7,
  shape: { kind: "plate", region, metresPerUnit: 1 },
  motion: { kind: "dynamic", density: 1 },
} as const;
export const platform = {
  id: Symbol("floor"),
  x: 0,
  y: -0.25,
  shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
  motion: { kind: "fixed" },
} as const;
export function hit(id: BodyId, amount = 24): BodyImpulse {
  return {
    target: { id, accepts: "N s" },
    x: { unit: "N s", value: 0 },
    y: { unit: "N s", value: amount },
    at: local.on(id, spot),
  };
}
export function drop(
  fork: Parameters<typeof assembly>[1],
  start: number,
  others: readonly Body[] = [],
) {
  const world = createTimedWorld(Symbol(), step);
  const [state, solver] = result(
    world.edit((d) =>
      assembly(d, fork, {
        gravity: { x: 0, y: -10 },
        bodies: [part, platform, ...others],
      }),
    ),
  );
  const initial = result(world.read(state));
  const id = initial.member(part.id)!,
    base = initial.member(platform.id)!;
  const control = scene(world, start, state, pair(id, base));
  return {
    ...control,
    get shapes() {
      return [
        outline(region, spot, local.metres, "#22221c", {
          width: 10,
          height: 9.6,
        }),
        platform.shape,
      ] as const;
    },
    world,
    state,
    solver,
    id,
    strike: control.input(() =>
      world.edit((d) => d.submit(solver, "strike", hit(id), captureLoad)),
    ),
  };
}
