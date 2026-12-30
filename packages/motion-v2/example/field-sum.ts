import {
  additiveField,
  directionalSource,
  mountedSource,
  sampleField,
  unitBearing,
  type AdditiveSource,
  type Field,
  type WorldVector,
} from "@promptctl/candymotion";
import { point, tick } from "./source-field.js";

const unit = "m/s²";
const at = point(3, -2);
const when = tick(17);
const east = Symbol("east");
const west = Symbol("west");
function source(id: symbol, x: number, y = 0): AdditiveSource<typeof unit> {
  return {
    id,
    field: {
      sample(probe, time) {
        if (
          probe.frame !== "world" ||
          probe.x !== at.x ||
          probe.y !== at.y ||
          time.unit !== when.unit ||
          time.value !== when.value
        )
          throw Error("field did not share the point and instant");
        return { frame: "world", x: { unit, value: x }, y: { unit, value: y } };
      },
    },
  };
}

function expect(
  members: ReadonlyArray<AdditiveSource<typeof unit>>,
  x: number,
  y = 0,
) {
  const read = sampleField(additiveField(unit, members), at, when);
  if (
    !read ||
    read.value.x.value !== x ||
    read.value.y.value !== y ||
    read.value.x.unit !== unit ||
    read.when.value !== 17 ||
    members.some(({ id }) => !read.sources.includes(id)) ||
    read.sources.length !== members.length
  )
    throw Error(`expected the declared sources at (${x}, ${y})`);
  return read;
}
const a = source(east, 2),
  b = source(west, -2);
const held = expect([a, b], 0);
expect([b], -2);
expect([a], 2);
if (sampleField(additiveField(unit, []), at, when) !== undefined)
  throw Error("empty field looked like a measured zero");
expect([a, source(west, 2)], 4);
const almost = source(west, -2 + 1 / 1024);
expect([a, almost], 1 / 1024);
expect([almost, a], 1 / 1024);
expect([a, source(west, 0, 2)], 2, 2);
expect([source(east, 0, 2), source(west, -2)], -2, 2);
const borrowed: { unit: typeof unit; value: number } = { unit, value: 0 };
expect(
  [
    {
      id: east,
      field: {
        sample: () => ({
          frame: "world",
          get x() {
            borrowed.value = 2;
            return borrowed;
          },
          get y() {
            borrowed.value = 3;
            return borrowed;
          },
          get then() {
            throw Error("the vector's unused then property was read");
          },
        }),
      },
    },
  ],
  2,
  3,
);
if (held.sources.length !== 2 || held.value.x.value !== 0)
  throw Error("earlier cancellation changed with the selection");

// An independently authored force field resolves each local axis into world space.
const body = Symbol("force carrier");
const local = { frame: { local: body } as const, x: 0, y: 0 };
const force = (
  id: symbol,
  angle: number,
  axis: readonly [number, number],
): AdditiveSource<"N"> => ({
  id,
  field: {
    sample() {
      const { forward } = mountedSource(
        { id: body, x: 5, y: 4, angle },
        directionalSource(local, axis),
      );
      const [x, y] = unitBearing(forward);
      return {
        frame: "world",
        x: { unit: "N", value: 2 * x },
        y: { unit: "N", value: 2 * y },
      };
    },
  },
});
for (const [angle, x, y] of [
  [0, 2, 2],
  [Math.PI / 2, -2, 2],
] as const) {
  const result = sampleField(
    additiveField("N", [
      force(east, angle, [1, 0]),
      force(west, angle, [0, 1]),
    ]),
    at,
    when,
  );
  if (
    !result ||
    Math.abs(result.value.x.value - x) > 1e-12 ||
    Math.abs(result.value.y.value - y) > 1e-12
  )
    throw Error("local forces were added without converting their axes");
}

// The wind author blends target velocities with resistance and sums resistance.
function windBlend(
  sources: ReadonlyArray<{ speed: number; resistance: number }>,
) {
  const resistance = sources.reduce((sum, input) => sum + input.resistance, 0);
  const weightedSpeed = sources.reduce(
    (sum, input) => sum + input.resistance * input.speed,
    0,
  );
  return { target: weightedSpeed / resistance, resistance };
}
const wind = windBlend([
  { speed: 2, resistance: 1 },
  { speed: 2, resistance: 1 },
]);
if (wind.target !== 2 || wind.resistance !== 2)
  throw Error("wind mixing used acceleration addition");

function refuses(read: () => unknown) {
  try {
    read();
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return;
    throw error;
  }
  throw Error("accepted an incompatible field");
}
const velocity: Field<WorldVector<"m/s">> = {
  sample: () => ({
    frame: "world",
    x: { unit: "m/s", value: 2 },
    y: { unit: "m/s", value: 0 },
  }),
};
refuses(() =>
  // @ts-expect-error Velocity is not acceleration.
  sampleField(additiveField(unit, [{ id: west, field: velocity }]), at, when),
);
refuses(() =>
  // @ts-expect-error Combining fields requires simulation time.
  sampleField(additiveField(unit, [a, b]), at, { unit: "host ms", value: 17 }),
);
refuses(() => additiveField(unit, [a, a]));
const supplied = Object.assign([a, b], { map: () => [] });
Object.defineProperty(supplied, Symbol.iterator, {
  value: () => {
    throw Error("declarations used a custom iterator");
  },
});
expect(supplied, 0);
expect([a, source(Symbol("east"), -2)], 0);
const sparse = new Array<AdditiveSource<typeof unit>>(2);
sparse[0] = a;
refuses(() => additiveField(unit, sparse));
refuses(() =>
  // @ts-expect-error A unit must be declared before assembling sources.
  additiveField(undefined, [a, b]),
);
const asynchronous = additiveField(unit, [
  {
    id: Symbol("delayed source"),
    field: {
      // @ts-expect-error This sampler must return its vector in this call.
      async sample() {
        await Promise.resolve();
        throw Error("delayed field refused");
      },
    },
  },
]);
refuses(() => sampleField(asynchronous, at, when));
