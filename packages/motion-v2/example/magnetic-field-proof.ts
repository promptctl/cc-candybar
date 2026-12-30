import {
  accepted,
  captureTick,
  createTimedWorld,
  PackedGrains,
  placedVectorField,
  polyline,
  sampleField,
  whole,
  type Field,
  type GrainRows,
  type LocalVector,
  type Point,
  type Quantity,
  type Tick,
  type WorldVector,
} from "@promptctl/candymotion";
import { coilField, magneticStudy } from "./magnetic-field.js";
import { comparePackedProbes, probeStep } from "./magnetic-probes.js";
import {
  measureFlux,
  probePoint,
  type MagneticField,
} from "./magnetic-reading.js";
import { result } from "./result.js";

const when = (value: number): Tick => ({ unit: "simulation tick", value });
const tesla = (value: number): Quantity<"T"> => ({ unit: "T", value });
type Sample = ReturnType<typeof measureFlux>;
function check(pass: unknown, reason: string): asserts pass {
  if (!pass) throw Error(reason);
}
function near(actual: number | undefined, expected: number) {
  check(
    actual !== undefined && Math.abs(actual - expected) <= 1e-12,
    `expected ${expected}, got ${actual}`,
  );
}
function reading(sample: Sample, x: number, y: number) {
  check(sample, "expected a field reading");
  near(sample.x, x);
  near(sample.y, y);
  near(sample.magnitude, Math.hypot(x, y));
  if (x === 0 && y === 0)
    check(sample.bearing === undefined, "zero acquired a direction");
  else near(sample.bearing, Math.atan2(y, x));
}
function refuses(run: () => unknown) {
  try {
    run();
  } catch {
    return;
  }
  throw Error("expected a refusal");
}

const study = magneticStudy();
reading(study.read().fixed.sample, 0.4, 0);
reading(study.read().traveller.sample, 0.6, -0.2);
const retained = study.read();
check(study.read() === retained, "read did not retain its accepted answer");
result(study.moveCoil());
reading(study.read().fixed.sample, 0.2, 0);
reading(study.read().traveller.sample, 0.6, -0.2);
result(study.turn());
reading(study.read().fixed.sample, 0, 0.2);
reading(study.read().traveller.sample, 0.2, 0.6);
result(study.power(false));
reading(study.read().fixed.sample, 0, 0);
reading(study.read().traveller.sample, 0, 0);
result(study.useUniform(true));
check(study.read().source === undefined, "uniform required a coil");
reading(study.read().fixed.sample, 0.125, -0.25);
reading(study.read().traveller.sample, 0.125, -0.25);
result(study.dispose());
reading(retained.fixed.sample, 0.4, 0);

const rightAngle = magneticStudy();
result(rightAngle.moveCoil());
result(rightAngle.moveCoil());
result(rightAngle.turn());
reading(rightAngle.read().fixed.sample, 0, 0);
result(rightAngle.dispose());

const far = probePoint(2 ** 54, 2 ** 54);
reading(
  measureFlux({
    field: coilField({ at: far, angle: Math.PI / 2 }, { unit: "A", value: 2 }),
    at: far,
    when: when(4),
  }),
  0,
  0.2,
);

// The source and probe share displayed coordinates but have different
// stations on the authored path.
const exactTrack = polyline("world", [
  { id: Symbol("Track start"), at: far },
  { id: Symbol("Track end"), at: probePoint(far.x + 4, far.y) },
]);
const origin = exactTrack.sample({ unit: "m", value: 0.75 }).at;
const along = exactTrack.sample({ unit: "m", value: 1.5 }).at;
check(
  far.x === origin.x && origin.x === along.x && origin.y === along.y,
  "expected rounding to collapse the displayed positions",
);
const axes = Symbol("Track-relative axes");
function transverseField(origin: Point<"world">) {
  return placedVectorField(
    { frame: axes, origin, angle: Math.PI / 2 },
    "T",
    ({ frame, y }) => ({ frame, x: tesla(-y), y: tesla(0) }),
  );
}
reading(
  measureFlux({ field: transverseField(origin), at: along, when: when(8) }),
  0,
  0.75,
);
reading(
  measureFlux({ field: transverseField(along), at: origin, when: when(8) }),
  0,
  -0.75,
);
reading(
  measureFlux({ field: transverseField(origin), at: far, when: when(8) }),
  0,
  -0.75,
);
reading(
  measureFlux({ field: transverseField(far), at: along, when: when(8) }),
  0,
  1.5,
);

const inLocalPath = placedVectorField(
  { frame: axes, origin: probePoint(0, 0), angle: 0 },
  "T",
  (local) => {
    const path = polyline(local.frame, [
      {
        id: Symbol("Local start"),
        at: { frame: local.frame, x: far.x, y: far.y },
      },
      { id: Symbol("Local end"), at: local },
    ]);
    return { frame: local.frame, x: tesla(path.length.value), y: tesla(0) };
  },
);
reading(
  measureFlux({ field: inLocalPath, at: origin, when: when(8) }),
  0.75,
  0,
);

const largeOrigin = probePoint(-1e308, 0);
const largeProbe = probePoint(1e308, 0);
const largeField = placedVectorField(
  { frame: axes, origin: largeOrigin, angle: Math.PI / 4 },
  "T",
  ({ frame, x, y }) => {
    near(y / 1e308, -Math.SQRT2);
    return { frame, x: tesla(x / 1e308), y: tesla(0) };
  },
);
reading(
  measureFlux({ field: largeField, at: largeProbe, when: when(8) }),
  1,
  1,
);
let triedUnrepresentable = false;
const unrepresentable = placedVectorField(
  { frame: axes, origin: largeOrigin, angle: 0 },
  "T",
  () => {
    triedUnrepresentable = true;
    return undefined;
  },
);
refuses(() => sampleField(unrepresentable, largeProbe, when(8)));
check(!triedUnrepresentable, "unrepresentable local probe reached the law");

const frame = Symbol("Independent local frame");
const foreign = Symbol("Foreign frame");
const centre = { frame: "world" as const, x: 10, y: -2 };
const pose = {
  frame: frame as symbol,
  origin: centre,
  angle: Math.atan2(3, 4),
};
const point = probePoint(13.3, -1.4);
const scratch = { unit: "T" as const, value: 0 };
let calls = 0;
const field = placedVectorField(pose, "T", (at, time) => {
  check(at.frame === frame, "local frame changed after placement");
  calls++;
  return {
    frame: at.frame,
    get then(): never {
      throw Error("valid samples do not use a then property");
    },
    get x() {
      scratch.value = at.x + time.value / 10;
      return scratch;
    },
    get y() {
      scratch.value = -2 * at.y;
      return scratch;
    },
  };
});
centre.x = 100;
pose.angle = Math.PI;
pose.frame = foreign;
const previous = measureFlux({ field, at: point, when: when(7) });
reading(previous, 1.16, 4.62);
reading(measureFlux({ field, at: point, when: when(19) }), 2.12, 5.34);
scratch.value = -10000;
reading(previous, 1.16, 4.62);
const beforeRefusals = calls;
refuses(() =>
  sampleField(
    field,
    { ...point, frame: "screen" } as unknown as Point<"world">,
    when(7),
  ),
);
refuses(() =>
  sampleField(field, point, { unit: "host ms", value: 7 } as unknown as Tick),
);
check(calls === beforeRefusals, "invalid inputs reached the law");
const badFrame = placedVectorField(
  { frame, origin: point, angle: 0 },
  "T",
  () =>
    ({ frame: foreign, x: tesla(1), y: tesla(2) }) as unknown as LocalVector<
      typeof frame,
      "T"
    >,
);
const badUnit = placedVectorField(
  { frame, origin: point, angle: 0 },
  "T",
  () =>
    ({
      frame,
      x: { unit: "N", value: 1 },
      y: tesla(2),
    }) as unknown as LocalVector<typeof frame, "T">,
);
refuses(() => sampleField(badFrame, point, when(7)));
refuses(() => sampleField(badUnit, point, when(7)));
const outside = placedVectorField(
  { frame, origin: point, angle: 0 },
  "T",
  () => undefined,
);
check(
  measureFlux({ field: outside, at: point, when: when(7) }) === undefined,
  "absence became measured zero",
);

const world = createTimedWorld(Symbol("Bound meter"), probeStep);
const location = result(
  world.install({ id: Symbol(), initial: point }, (value) => value),
);
const clock = result(
  world.install({ id: Symbol(), initial: when(7) }, captureTick),
);
const flux = result(
  world.install<MagneticField>(
    { id: Symbol(), initial: field },
    (value) => value,
  ),
);
const role = Symbol("Flux source");
class Provider {
  get [role]() {
    return flux;
  }
  get at() {
    return location;
  }
  get when() {
    return clock;
  }
  get gradient(): never {
    throw Error("unexpected gradient");
  }
  get paint(): never {
    throw Error("unexpected paint");
  }
}
const bound = result(
  world.bind(
    measureFlux,
    [role, "at", "when"],
    new Provider(),
    (field, at, when) => ({
      field,
      at,
      when,
    }),
  ),
);
reading(result(world.evaluate(bound)), 1.16, 4.62);
const beforeRefusal = world.revision;
const invalid = world.edit((draft) => {
  draft.set(location, probePoint(200, 50));
  draft.set(clock, when(7.5));
});
check(
  !invalid.accepted && world.revision === beforeRefusal,
  "a rejected edit changed the meter",
);
reading(result(world.evaluate(bound)), 1.16, 4.62);
result(world.set(clock, when(19)));
reading(result(world.evaluate(bound)), 2.12, 5.34);
result(world.set(clock, when(7)));
reading(result(world.evaluate(bound)), 1.16, 4.62);
result(world.dispose());

// The caller can author a uniform field with a reusable sample row.
const row = { unit: "T" as const, value: 0 };
const sample = {
  frame: "world" as const,
  get x() {
    row.value = 0.125;
    return row;
  },
  get y() {
    row.value = -0.25;
    return row;
  },
};
const uniform: MagneticField = { sample: () => sample };
const captured = measureFlux({
  field: uniform,
  at: probePoint(3, 8),
  when: when(7),
});
row.value = 77;
reading(captured, 0.125, -0.25);

// The other provider keeps y before x and lends one reusable coordinate row.
class BorrowedColumns implements GrainRows {
  readonly #scratch = { x: 0, y: 0 };
  constructor(private readonly rows = new PackedGrains()) {}
  copy() {
    return new BorrowedColumns(this.rows.copy());
  }
  visit(take: Parameters<GrainRows["visit"]>[0]) {
    return this.rows.visit((id, y, x) => take(id, x, y));
  }
  get(id: number) {
    const point = this.rows.get(id, this.#scratch);
    if (!point) return;
    const { x: y, y: x } = point;
    this.#scratch.x = x;
    this.#scratch.y = y;
    return this.#scratch;
  }
  put(id: number, x: number, y: number) {
    return this.rows.put(id, y, x);
  }
  remove(id: number) {
    return this.rows.remove(id);
  }
}
for (const provider of [field, uniform]) {
  const comparison = comparePackedProbes(provider, when(7));
  const borrowed = comparePackedProbes(
    provider,
    when(7),
    new BorrowedColumns(),
  );
  check(
    JSON.stringify(borrowed) === JSON.stringify(comparison),
    "borrowed columns changed a selected sample or the measured work",
  );
  check(
    comparison.count === 200 &&
      comparison.moved === 200 &&
      comparison.repackForks === 200 &&
      comparison.repackVisits === 0 &&
      comparison.inspectedRows === 600 &&
      comparison.members === 203 &&
      comparison.quietTicks === 360_000 &&
      comparison.quietFieldCalls === 0,
    "packed work accounting changed",
  );
  for (const stage of [comparison.before, comparison.after])
    check(
      stage.selectedRows === 200 &&
        stage.bulkRowVisits === 0 &&
        stage.fieldCalls === 400 &&
        stage.rowForks === 0,
      "selected reads scanned or copied storage",
    );
  check(comparison.retained, "disposed world lost its captured sample");
}

for (const unrelated of [0, 32, 64]) {
  const world = createTimedWorld(Symbol("Meter locality"), probeStep);
  const suppliedField = coilField(
    { at: probePoint(0, 0), angle: 0 },
    { unit: "A", value: 2 },
  );
  const withPaint = (x: number) => ({
    ...probePoint(x, 0),
    get paint(): never {
      throw Error("meter read paint");
    },
  });
  const probe = result(
    world.install({ id: Symbol(), initial: withPaint(0.5) }, (p) => p),
  );
  const output = result(
    world.install<Sample>({ id: Symbol(), initial: undefined }, (v) => v),
  );
  let samples = 0;
  let peerReads = 0;
  let peerRuns = 0;
  result(
    world.edit((d) => {
      d.evolve(
        [whole(output, Object.is)],
        {
          initial: 0,
          evolve(prior, x: number, interval) {
            samples++;
            return {
              next: prior,
              output: [
                measureFlux({
                  field: suppliedField,
                  at: probePoint(x, 0),
                  when: interval.start,
                }),
              ],
              needs: [],
            };
          },
        },
        [0],
        [accepted(probe, (at) => at.x)],
        (x) => x,
      );
      for (let i = 0; i < unrelated; i++) {
        const input = d.install({ id: Symbol(), initial: i });
        const target = d.install({ id: Symbol(), initial: -1 });
        d.derive(
          target,
          (n: number) => {
            peerRuns++;
            return n + 1;
          },
          [0],
          [
            accepted(input, (n) => {
              peerReads++;
              return n;
            }),
          ],
          (n) => n,
        );
      }
    }),
  );
  result(world.time.advance(1));
  const oldReads = peerReads;
  const old = result(world.read(output));
  result(world.set(probe, withPaint(0.5)));
  check(
    !world.time.wake && result(world.read(output)) === old,
    "equal probe requested time",
  );
  result(world.set(probe, withPaint(1)));
  result(world.time.advance(1));
  reading(old, 0.4, 0);
  reading(result(world.read(output)), 0.6, 0);
  check(
    samples === 2 && peerReads === oldReads && peerRuns === unrelated,
    "unrelated work ran",
  );
  result(world.dispose());
}

function incompatible(
  at: Point<"screen">,
  time: Quantity<"host ms">,
  wind: Field<WorldVector<"m/s">>,
) {
  // @ts-expect-error A screen point needs mapping before sampling.
  sampleField(field, at, when(7));
  // @ts-expect-error A field samples a named simulation instant.
  sampleField(field, point, time);
  // @ts-expect-error A speed field does not supply flux.
  measureFlux({ field: wind, at: point, when: when(7) });
}
void incompatible;
