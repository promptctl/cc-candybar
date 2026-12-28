import {
  createWorld,
  type Operation,
  type Point,
  type Quantity,
  type Reading,
} from "@promptctl/candymotion";
import { result } from "./result.js";

export type Surface = {
  readonly at: Point<"world">;
  readonly projectedArea: Quantity<"m²">;
};
type Intensity = Quantity<"W/m²">;
type Inputs = { readonly surface: Surface; readonly intensity: Intensity };
export type Load = {
  readonly at: Point<"world">;
  readonly x: Quantity<"N">;
  readonly y: Quantity<"N">;
};

// A fully absorbed beam travelling in the positive x direction.
export const radiationPressure: Operation<Inputs, Load> = ({
  surface,
  intensity,
}) => ({
  at: surface.at,
  x: {
    unit: "N",
    value: (intensity.value / 299792458) * surface.projectedArea.value,
  },
  y: { unit: "N", value: 0 },
});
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
for (const at of [
  { frame: "world", x: 3, y: 7 },
  { frame: "world", x: -2, y: 1 },
] as const) {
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
  const query = result(
    world.bind(radiationPressure, inputs, { surface, intensity }, project),
  );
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
function connect(surface: Reading<typeof stage, Surface> | undefined) {
  return world.bind(radiationPressure, inputs, { surface, intensity }, project);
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
