import {
  createWorld,
  type Operation,
  type Point,
} from "@promptctl/candymotion";
import {
  drag,
  type Air,
  type Sample,
  type Motion,
  type Tick,
  type Speed,
} from "./drag.js";
import { result } from "./result.js";

const now: Tick = { unit: "simulation tick", value: 4 };
const duration = { unit: "simulation s", value: 0.1 } as const;
const speed = (value: number): Speed => ({ unit: "m/s", value });
const motion = (x: number, metresPerSecond: number): Motion => ({
  position: { frame: "world", x, y: 0 },
  velocity: speed(metresPerSecond),
});
const dust = motion(0, 0),
  ember = motion(1, 6);
const analytic: Air = { sample: () => speed(4) };
function grid(right: number): Air {
  const data = [speed(4), speed(right)] as const;
  return {
    sample(at, time) {
      if (time.value !== 4 || at.y !== 0 || (at.x !== 0 && at.x !== 1))
        throw Error("outside sample");
      return data[at.x];
    },
  };
}
const world = createWorld(Symbol());
const wind = result(
  world.install<Air>({ id: Symbol(), initial: analytic }, (v) => v),
);
const time = result(world.install({ id: Symbol(), initial: now }, (v) => v));
const interval = result(
  world.install({ id: Symbol(), initial: duration }, (v) => v),
);
function bind(initial: Motion) {
  const motion = result(world.install({ id: Symbol(), initial }, (v) => v));
  return result(
    world.bind(
      drag,
      ["motion", "wind", "time", "duration"],
      { motion, wind, time, duration: interval },
      (motion, wind, time, duration) => ({ motion, wind, time, duration }),
    ),
  );
}
const left = bind(dust),
  right = bind(ember);
function check(source: Air, second: number) {
  const direct = drag({ motion: ember, wind: source, time: now, duration });
  const l = result(world.evaluate(left)),
    r = result(world.evaluate(right));
  if (
    l.value !== 0.4 ||
    r.value !== second ||
    direct.value !== second ||
    l.unit !== "N s" ||
    r.unit !== "N s"
  )
    throw Error("incorrect impulse");
}
check(analytic, -0.2);
for (const [source, expected] of [
  [grid(4), -0.2],
  [grid(6), 0],
] as const) {
  result(world.set(wind, source));
  check(source, expected);
}

const read: Operation<Sample, Speed> = (sample) => sample(ember.position, now);
const sample = result(
  world.install({ id: Symbol(), initial: grid(6).sample }, (fn) => fn),
);
const sampleSpeed = result(world.bind(read, ["sample"], { sample }, (f) => f));
if (
  result(world.evaluate(sampleSpeed)).value !== 6 ||
  read(analytic.sample).value !== 4
)
  throw Error("callable input");
function invalid(at: Point<"screen">) {
  // @ts-expect-error The field must supply speed, not elapsed time.
  const wrong: Air = { sample: () => duration };
  void wrong;
  // @ts-expect-error A screen position needs a physical mapping.
  analytic.sample(at, now);
}
void invalid;
