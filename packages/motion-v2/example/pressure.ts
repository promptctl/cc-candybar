import { createWorld, type Point, type Reading } from "@promptctl/candymotion";
import { result } from "./result.js";

import {
  radiationPressure,
  type Intensity,
  type Surface,
} from "./radiation.js";
const beam = (value: number): Intensity => ({ unit: "W/m²", value });
const daylight = beam(299792458);
const stage = Symbol("stage");
const world = createWorld(stage);
const intensity = result(
  world.install({ id: Symbol(), initial: daylight }, (v) => ({ ...v })),
);

const project = (surface: Surface, intensity: Intensity) => ({
  surface,
  intensity,
});
const inputs = ["surface", "intensity"] as const;
function connect(surface: Reading<typeof stage, Surface> | undefined) {
  return world.bind(radiationPressure, inputs, { surface, intensity }, project);
}
{
  const at = { frame: "world", x: 3, y: 7 } as const;
  const face = (value: number): Surface => ({
    at,
    projectedArea: { unit: "m²", value },
  });
  const surface = result(
    world.install({ id: Symbol(), initial: face(2) }, (v) => ({
      ...v,
      at: { ...v.at },
      projectedArea: { ...v.projectedArea },
    })),
  );
  const query = result(connect(surface));
  function check(expected: number) {
    const load = result(world.evaluate(query));
    if (
      load.at.frame !== "world" ||
      load.at.x !== at.x ||
      load.at.y !== at.y ||
      load.x.unit !== "N" ||
      load.x.value !== expected ||
      load.y.value !== 0
    )
      throw Error("incorrect point load");
  }
  if (
    radiationPressure({ surface: face(2), intensity: daylight }).x.value !== 2
  )
    throw Error("pressure");
  check(2);
  result(world.set(surface, face(4)));
  check(4);
  result(world.set(intensity, beam(0)));
  check(0);
  result(world.set(intensity, daylight));
  check(4);
  result(
    world.edit((d) => {
      d.withdraw(query);
      d.withdraw(surface);
    }),
  );
}
const before = world.revision;
const missing = connect(undefined);
if (
  missing.accepted ||
  missing.cause !== "missing endpoint" ||
  missing.role !== "surface" ||
  world.revision !== before
)
  throw Error("missing surface");
function invalid(
  position: Reading<typeof stage, Point<"world">>,
  screen: Point<"screen">,
) {
  world.bind(
    radiationPressure,
    inputs,
    { surface: position, intensity },
    // @ts-expect-error A position alone has no projected area.
    project,
  );
  radiationPressure({
    // @ts-expect-error The application point must be in the physical frame.
    surface: { at: screen, projectedArea: { unit: "m²", value: 2 } },
    intensity: daylight,
  });
}
void invalid;

// The population provides orientation and actual area in separate columns.
const flakes = {
  at: [
    { frame: "world", x: 20, y: 5 },
    { frame: "world", x: -2, y: 1 },
  ],
  area: [11, 6],
  normalX: [1, 0.5],
} as const;
const population = result(
  world.install({ id: Symbol(), initial: flakes }, (v) => v),
);
function flake(index: 0 | 1) {
  return result(
    world.bind(
      radiationPressure,
      ["population", "intensity"],
      { population, intensity },
      (batch, light) =>
        project(
          {
            at: batch.at[index],
            projectedArea: {
              unit: "m²",
              value: batch.area[index] * batch.normalX[index],
            },
          },
          light,
        ),
    ),
  );
}
const selected = flake(1);
const first = result(world.evaluate(flake(0)));
if (first.at.x !== 20 || first.at.y !== 5 || first.x.value !== 11)
  throw Error("wrong first flake");
const second = result(world.evaluate(selected));
if (
  second.at.x !== -2 ||
  second.at.y !== 1 ||
  second.x.value !== 3 ||
  second.y.value !== 0
)
  throw Error("wrong flake or orientation");
result(world.set(intensity, beam(0)));
if (result(world.evaluate(selected)).x.value !== 0)
  throw Error("illuminated through the screen");
