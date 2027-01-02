import {
  createTimedWorld,
  emitter,
  polyline,
  type Point,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const at = (x: number, y: number): Point<"world"> => ({ frame: "world", x, y });
const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
const trail = result(emitter(world));
const line = polyline(
  "world",
  [at(0, 0), at(1, 0), at(1, 3)].map((at) => ({ id: Symbol(), at })),
);
result(
  trail.along(line, 4, {
    aim: "world",
    speed: { unit: "m/s", value: 0 },
    direction: [0, 1],
    halfAngle: { unit: "rad", value: 0 },
  }),
);
result(world.time.advance(1));
const frame = result(world.read(trail.grains.state));
for (const [number, x, y] of [
  [0, 0.5, 0],
  [1, 1, 0.5],
  [2, 1, 1.5],
  [3, 1, 2.5],
] as const) {
  const id = frame.member(number);
  const p = id && frame.get(id);
  if (!p || p.x !== x || p.y !== y) throw Error(`wrong station ${number}`);
}
result(world.dispose());
