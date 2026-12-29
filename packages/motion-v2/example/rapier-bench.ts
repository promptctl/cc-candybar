import { counted, nativeCost } from "./rapier-counters.js";
import { createTimedWorld } from "@promptctl/candymotion";
import { assembly, type Body } from "@promptctl/candymotion/rapier";
import { step } from "./drive.js";
import { result } from "./result.js";
import { R } from "./rapier-load.js";

export function supported(x: number) {
  const box: Body = {
    id: Symbol("box"),
    x,
    y: 2,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  const floor: Body = {
    id: Symbol("support"),
    x,
    y: -0.25,
    shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
    motion: { kind: "fixed" },
  };
  return [box, floor] as const;
}
export function bench(bodies: readonly Body[], gravity = -10) {
  const counts = nativeCost();
  const world = createTimedWorld(Symbol(), step);
  const [state, solver] = result(
    world.edit((d) =>
      assembly(
        d,
        { ...R, ...counted(R, () => counts) },
        { gravity: { x: 0, y: gravity }, bodies },
      ),
    ),
  );
  const read = () => result(world.read(state));
  const pose = (body: Body) => {
    const frame = read();
    return frame.get(frame.member(body.id)!)!;
  };
  const inspect = () => result(world.inspect());
  const time = world.time;
  return { world, state, solver, read, pose, counts, inspect, time };
}
