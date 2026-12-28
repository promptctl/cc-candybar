import {
  createWorld,
  type Operation,
  type Point,
  type Reading,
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
const dust: Motion = {
  position: { frame: "world", x: 0, y: 0 },
  velocity: speed(0),
};
const particles = { x: [99, 1], speed: [22, 6] } as const;
const ember = (data: typeof particles): Motion => ({
  position: { frame: "world", x: data.x[1], y: 0 },
  velocity: speed(data.speed[1]),
});
const analytic: Air = { sample: () => speed(4) };
function grid(right: number): Air {
  const data = [speed(4), speed(right)] as const;
  return {
    sample(at, time) {
      if (at.y !== 0 || (at.x !== 0 && at.x !== 1))
        throw Error("outside sample");
      if (time.value === 7) return speed(5);
      if (time.value !== 4) throw Error("missing time sample");
      return data[at.x];
    },
  };
}
const scope = Symbol();
const world = createWorld(scope);
const wind = result(
  world.install<Air>({ id: Symbol(), initial: analytic }, (v) => v),
);
const time = result(world.install({ id: Symbol(), initial: now }, (v) => v));
const interval = result(
  world.install({ id: Symbol(), initial: duration }, (v) => v),
);
function bind<T>(
  motion: Reading<typeof scope, T>,
  select: Operation<T, Motion>,
) {
  return result(
    world.bind(
      drag,
      ["motion", "wind", "time", "duration"],
      { motion, wind, time, duration: interval },
      (value, wind, time, duration) => ({
        motion: select(value),
        wind,
        time,
        duration,
      }),
    ),
  );
}
const grain = result(world.install({ id: Symbol(), initial: dust }, (v) => v));
const cloud = result(
  world.install({ id: Symbol(), initial: particles }, (v) => v),
);
const left = bind(grain, (v) => v),
  right = bind(cloud, ember);
function check(source: Air, second: number, instant = now, first = 0.4) {
  const direct = drag({
    motion: ember(particles),
    wind: source,
    time: instant,
    duration,
  });
  const l = result(world.evaluate(left)),
    r = result(world.evaluate(right));
  if (
    l.value !== first ||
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
  const later: Tick = { ...now, value: 7 };
  result(world.set(time, later));
  check(source, -0.1, later, 0.5);
  result(world.set(time, now));
  check(source, expected);
}

const read: Operation<Sample, Speed> = (sample) =>
  sample(ember(particles).position, now);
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
