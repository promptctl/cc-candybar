import { pair } from "./rapier-pair.js";
export { impacts, type PartPicture } from "./rapier-pair.js";
import { pictures } from "./pictures.js";
import {
  createTimedWorld,
  cut,
  materialFrame,
  measure,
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
import { playback } from "./host.js";
import { result } from "./result.js";
const region = cut(plate, at(2, 0), at(2, 1)).find(
  (p) => measure(p.region).centroid.x > 2,
)!.region;
export const local = materialFrame(measure(region).centroid, 1);
export const mark = local.metres(at(3.5, 2));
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
    at: { frame: { local: id }, x: mark.x, y: mark.y },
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
  const control = playback(world.time, start);
  const frames = pictures(world, state, pair(id, base));
  return {
    ...control,
    ...frames,
    shapes: [outline, platform.shape] as const,
    world,
    state,
    solver,
    id,
    strike: control.input(() => {
      result(
        world.edit((d) => d.submit(solver, "strike", hit(id), captureLoad)),
      );
    }),
    dispose() {
      result(world.dispose());
    },
  };
}

export const outline = {
  contours: region.contours.map((loop) => loop.map((p) => local.metres(p))),
  mark,
  ink: "#22221c",
  span: { width: 10, height: 9.6 },
};
