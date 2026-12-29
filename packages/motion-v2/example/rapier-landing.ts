import {
  capturePoint,
  createTimedWorld,
  locate,
  materialFrame,
  measure,
  type Point,
  type Region,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type Body,
  type BodyLoad,
  type Frame,
  type Pose,
} from "@promptctl/candymotion/rapier";

import { result } from "./result.js";
type Fork = Parameters<typeof assembly>[1];

function member(frame: Frame, key: symbol) {
  const id = frame.member(key);
  if (!id) throw new Error("Missing installed body");
  return id;
}

export function installPlate<S extends symbol>(
  rapier: Fork,
  region: Region<S>,
  { x, y, angle }: Pick<Pose, "x" | "y" | "angle">,
  gravityY: number,
  others: readonly Body[] = [],
) {
  const metresPerUnit = 1;
  const frame = materialFrame(measure(region).centroid, metresPerUnit);
  const plate: Body = {
    id: Symbol("plate"),
    x,
    y,
    angle,
    motion: { kind: "dynamic", density: 1 },
    shape: { kind: "plate", region, metresPerUnit },
  };
  const world = createTimedWorld(Symbol("drop"), {
    unit: "simulation ms",
    value: 10,
  });
  const [state, port] = result(
    world.edit((d) =>
      assembly(d, rapier, {
        bodies: [plate, ...others],
        gravity: { x: 0, y: gravityY },
      }),
    ),
  );
  // [LAW:no-ambient-temporal-coupling] A replacement under the same description must not inherit a pending hit.
  const id = member(result(world.read(state)), plate.id);
  function at(point: Point<S>) {
    const { x, y } = frame.metres(point);
    return { x, y, frame: { local: id } };
  }
  function submit(source: string, amount: BodyLoad) {
    return world.edit((d) => d.submit(port, source, amount, captureLoad));
  }
  return {
    world,
    state,
    port,
    id,
    frame,
    at,
    submit,
    retire: () => world.set(state, { kind: "remove", id }),
  };
}

export const floor = Object.freeze({
  kind: "box",
  halfWidth: 8,
  halfHeight: 0.25,
});

export function landing<S extends symbol>(
  rapier: Fork,
  part: { region: Region<S>; mark: Point<NoInfer<S>> },
) {
  // A printed mark belongs to this piece, even when both pieces share a frame.
  const { region } = part;
  const mark = capturePoint(region.representation, part.mark);
  const coverage = locate(region, mark);
  if (coverage !== "material" && coverage !== "boundary")
    throw new RangeError("Expected a mark on the selected plate");
  const support: Body = {
    id: Symbol("floor"),
    x: 0,
    y: -floor.halfHeight,
    shape: floor,
    motion: { kind: "fixed" },
  };
  const run = installPlate(rapier, region, { x: 0, y: 5, angle: 0 }, -10, [
    support,
  ]);
  try {
    const base = member(result(run.world.read(run.state)), support.id);
    const at = run.at(mark);
    function kick(source: string, y: number) {
      return run.submit(source, {
        target: { id: run.id, accepts: "N s" },
        at,
        x: { unit: "N s", value: 0 },
        y: { unit: "N s", value: y },
      });
    }
    result(kick("release", -12));
    return { ...run, base, strike: () => kick("strike", 24) };
  } catch (error) {
    run.world.dispose();
    throw error;
  }
}
