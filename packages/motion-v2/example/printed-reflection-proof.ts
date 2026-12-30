import {
  accepted,
  createTimedWorld,
  cut,
  directionalSource,
  mapCut,
  mountedSource,
  plateFrame,
  reflectAt,
  Region,
  sameSurfacePoint,
  type Face,
  type Point,
  type Quantity,
  type Sample,
} from "@promptctl/candymotion";
import {
  captureReflectionBeam,
  reflectNormal,
  reflectSpot,
  sameReflectionBeam,
  type ReflectionBeam,
} from "./printed-reflection.js";
import { result } from "./result.js";

function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}
function near(actual: number, expected: number) {
  check(
    Math.abs(actual - expected) < 1e-12,
    `${actual} differs from ${expected}`,
  );
}
function power(
  reading: ReturnType<typeof reflectAt> | undefined,
  expected: readonly [number, number, number],
) {
  check(
    reading?.incident.unit === "W/m²" && reading.reflected.unit === "W/m²",
    "expected incident and reflected power per area",
  );
  near(reading.incident.value, expected[0]);
  near(reading.reflectance, expected[1]);
  near(reading.reflected.value, expected[2]);
}

const nominal = [8, 0.04, 0.32] as const;
const oblique = [4, 0.08918671280221276, 0.356746851208851] as const;
const irradiance = (value: number): Quantity<"W/m²"> => ({
  unit: "W/m²",
  value,
});
power(reflectAt(irradiance(8), 1, 1.5), nominal);
power(reflectAt(irradiance(8), 0.5, 1.5), oblique);
power(reflectAt(irradiance(8), 0.5, 1), [4, 0, 0]);
power(reflectAt(irradiance(8), 0, 1.5), [0, 0, 0]);
power(reflectAt(irradiance(8), -0.5, 1.5), [0, 0, 0]);
near(reflectAt(irradiance(8), 0.6, 0.8).reflectance, 0.999999943078319);
check(
  reflectAt(irradiance(8), 0.6 - 2 ** -53, 0.8).reflectance === 1,
  "the next smaller cosine is on the total reflection side",
);
const almostMatched = reflectAt(irradiance(8), 1, 1 + Number.EPSILON);
check(
  almostMatched.reflectance > 0 && almostMatched.reflected.value > 0,
  "the nearest representable index mismatch must still reflect",
);
near(reflectAt(irradiance(8), 1, 2 ** -27).reflectance, 0.9999999701976781);
near(reflectAt(irradiance(8), 2 ** -1022, Number.MAX_VALUE).reflectance, 0.68);

const material = Symbol("Drawing");
const cutDrawing = Symbol("Placed drawing");
const carrier = Symbol("Letter carrier");
const markAt = (x: number, y: number): Point<typeof material> => ({
  frame: material,
  x,
  y,
});
const blank = new Region(material, [
  [markAt(0, 0), markAt(4, 0), markAt(4, 2), markAt(0, 2)],
]);
const face: Face<typeof material> = {
  id: Symbol("Printed surface"),
  representation: material,
  domain: "face",
};
const placed = mapCut(
  face,
  cutDrawing,
  cut(blank, markAt(2, 0), markAt(2, 2)),
  () => ({ frame: cutDrawing, x: 10, y: -4 }),
);
function inheritedSpot(y: number) {
  const mark = { face, local: markAt(3.25, y) };
  const survivor = placed.survivors(mark);
  check(survivor.kind === "unique", "lost the selected printed surface");
  const original = placed.sourceAt(survivor.value);
  const piece = placed.pieceFor(survivor.value.face);
  check(
    piece &&
      original &&
      original !== "new surface" &&
      sameSurfacePoint(original, mark),
    "the varnish must follow its original printed mark",
  );
  near(survivor.value.local.x, 13.25);
  near(survivor.value.local.y, y - 4);
  return directionalSource(
    plateFrame(piece.region, 1).on(carrier, original.local),
    [1, 0],
  );
}
const spots = [inheritedSpot(0.5), inheritedSpot(1.5)] as const;
const mountAt = (angle: number, x = 10) =>
  ({ id: carrier, x, y: 20, angle }) as const;
type Mount = ReturnType<typeof mountAt>;
type Coatings = {
  readonly first: number;
  readonly second: number;
  readonly camera: number;
};
type Reading = ReturnType<typeof reflectNormal>;

const world = createTimedWorld(Symbol("Two printed spots"), {
  unit: "simulation ms",
  value: 10,
});
const mount = result(
  world.install({ id: Symbol("Mount"), initial: mountAt(0) }, (value) =>
    Object.freeze({ ...value }),
  ),
);
const coating = result(
  world.install<Coatings>(
    {
      id: Symbol("Coatings"),
      initial: { first: 1.5, second: 1.5, camera: 0 },
    },
    ({ first, second, camera }) => {
      if (
        !Number.isFinite(first) ||
        first <= 0 ||
        !Number.isFinite(second) ||
        second <= 0
      )
        throw RangeError("expected positive finite coating indices");
      return Object.freeze({ first, second, camera });
    },
  ),
);
const band = Symbol("Sampled band");
const beamAt = (value: number): ReflectionBeam => ({
  band,
  towardSource: [1, 0],
  irradiance: irradiance(value),
});
const borrowed = { unit: "W/m²" as const, value: 8 };
const reused = captureReflectionBeam({
  band,
  get irradiance() {
    borrowed.value = 8;
    return borrowed;
  },
  get towardSource() {
    borrowed.value = 0;
    return [1, 0] as const;
  },
});
check(
  reused?.irradiance.value === 8,
  "selecting direction overwrote borrowed irradiance",
);
const beam = result(
  world.install<ReflectionBeam | undefined>(
    { id: Symbol("Parallel beam"), initial: beamAt(8) },
    captureReflectionBeam,
  ),
);

const illumination = accepted(beam, (value) => value, sameReflectionBeam);
const keys = ["first", "second"] as const;
const evaluations = [0, 0] as [number, number];
const published: [Sample<Reading>[], Sample<Reading>[]] = [[], []];
const locations: [Point<"world"> | undefined, Point<"world"> | undefined] = [
  undefined,
  undefined,
];
const subscriptions = ([0, 1] as const).map((i) =>
  result(
    world.watch(
      [
        accepted(
          mount,
          (pose) => mountedSource(pose, spots[i]).forward,
          (a, b) => a[0] === b[0] && a[1] === b[1],
        ),
        illumination,
        accepted(coating, (value) => value[keys[i]]),
      ],
      (normal, beam, index) => {
        evaluations[i]++;
        return reflectNormal(normal, beam, index);
      },
      (sample) => published[i].push(sample),
    ),
  ),
);
const placements = ([0, 1] as const).map((i) =>
  result(
    world.watch(
      [
        accepted(
          mount,
          (pose) => mountedSource(pose, spots[i]).at,
          (a, b) => a.x === b.x && a.y === b.y,
        ),
      ],
      (point) => point,
      ({ result: point }) => {
        locations[i] = point;
      },
    ),
  ),
);
function location(i: 0 | 1) {
  const point = locations[i];
  check(point, "missing accepted print position");
  return point;
}
function latest(i: 0 | 1) {
  const reading = published[i].at(-1);
  check(reading, "missing accepted spot observation");
  return reading;
}
function work(first: number, second: number) {
  check(
    evaluations[0] === first && evaluations[1] === second,
    `unexpected evaluation counts ${evaluations}`,
  );
}

const mountRole = Symbol("accepted mounting");
const coatingRole = Symbol("coating");
const beamRole = Symbol("beam");
const provider = {
  [mountRole]: mount,
  [coatingRole]: coating,
  [beamRole]: beam,
  get cameraIntrinsics(): never {
    throw Error("reflection selected the camera");
  },
};
const query = result(
  world.bind(
    (inputs: {
      pose: Mount;
      medium: number;
      light: ReflectionBeam | undefined;
    }) => reflectSpot(inputs.pose, spots[0], inputs.light, inputs.medium),
    [mountRole, coatingRole, beamRole],
    provider,
    (pose, coat, light) => ({ pose, medium: coat.first, light }),
  ),
);
let cameraObservations = 0;
let camera = 0;
const cameraReader = result(
  world.watch(
    [accepted(coating, (value) => value.camera)],
    (value) => value,
    ({ result: value }) => {
      cameraObservations++;
      camera = value;
    },
  ),
);

const original = latest(0);
const originalLocation = location(0);
power(original.result, nominal);
power(latest(1).result, nominal);
work(1, 1);
let attempted = 0;
const guard = result(
  world.connect(
    [
      {
        role: mountRole,
        accepts(pose: Mount) {
          attempted = pose.angle;
          return pose.angle !== Math.PI / 3;
        },
      },
    ] as const,
    provider,
  ),
);
const prior = world.revision;
const refusal = world.set(mount, mountAt(Math.PI / 3));
check(
  !refusal.accepted &&
    attempted === Math.PI / 3 &&
    world.revision === prior &&
    latest(0) === original &&
    location(0) === originalLocation,
  "a refused tilt changed the accepted print reading",
);
work(1, 1);
result(world.withdraw(guard));
result(world.set(mount, mountAt(Math.PI / 3)));
work(2, 2);
power(latest(0).result, oblique);
power(latest(1).result, oblique);
check(
  latest(0).revision === latest(1).revision,
  "one tilt produced different accepted stamps",
);
const bound = world.evaluate(query);
check(
  bound.accepted && bound.revision === latest(0).revision,
  "bound meter lost its accepted stamp",
);
power(bound.result.optical, oblique);

const neighbor = latest(1);
result(world.set(coating, { first: 1, second: 1.5, camera: 0 }));
power(latest(0).result, [4, 0, 0]);
check(latest(1) === neighbor, "changing one index replaced the neighbor");
work(3, 2);
result(world.set(coating, { first: 1, second: 1.5, camera: 0.75 }));
check(
  !cameraReader.failure && cameraObservations === 2 && camera === 0.75,
  "camera did not reach its own reader",
);
result(world.set(mount, mountAt(Math.PI / 3)));
result(world.set(beam, beamAt(8)));
const packed = Float64Array.of(1.5, 1);
result(
  world.set(coating, {
    get first() {
      return packed[1]!;
    },
    get second() {
      return packed[0]!;
    },
    camera: 0.75,
  }),
);
work(3, 2);
check(!world.time.wake, "camera or equal copy requested physical work");

const firstPlace = location(0);
const secondPlace = location(1);
const matched = latest(0);
result(world.set(mount, mountAt(Math.PI / 3, 19)));
near(location(0).x - firstPlace.x, 9);
near(location(1).x - secondPlace.x, 9);
work(3, 2);
check(
  latest(0) === matched && latest(1) === neighbor,
  "translating under unchanged illumination replaced an optical reading",
);

for (const angle of [Math.PI / 2, Math.PI]) {
  result(world.set(mount, mountAt(angle)));
  power(latest(1).result, [0, 0, 0]);
  check(
    latest(1).result?.cosine === (angle === Math.PI / 2 ? 0 : -1),
    "the placed normal lost its sign at the tangent or back",
  );
}
result(
  world.edit((draft) => {
    draft.set(mount, mountAt(0, 2 ** 54));
    draft.set(beam, undefined);
  }),
);
check(latest(1).result === undefined, "an absent beam became a measured zero");
result(world.set(beam, beamAt(8)));
const distant = latest(1).result;
power(distant, nominal);
check(
  distant?.cosine === 1 && location(1).x + 1 === location(1).x,
  "world translation erased a valid normal",
);
result(world.set(beam, beamAt(0)));
power(latest(1).result, [0, 0.04, 0]);
work(8, 7);
const idle = world.time.advance(360_000);
result(idle);
check(
  !world.time.wake && idle.transfers.length === 0,
  "a passive print requested work",
);
work(8, 7);
// A direction's authored magnitude carries no optical power. A real change
// in direction or the selected band still gets its own observation.
const obliqueBeam = { ...beamAt(8), towardSource: [3, 4] } as const;
result(world.set(beam, obliqueBeam));
const obliqueSample = latest(1);
power(obliqueSample.result, [4.8, 0.06452497133057472, 0.30971986238675664]);
work(9, 8);
result(world.set(beam, { ...obliqueBeam, towardSource: [12, 16] }));
check(latest(1) === obliqueSample, "rescaling the bearing replaced the sample");
work(9, 8);
const secondBand = Symbol(band.description);
result(world.set(beam, { ...obliqueBeam, band: secondBand }));
check(latest(1).result?.band === secondBand, "lost the changed band identity");
work(10, 9);
result(world.set(beam, { ...obliqueBeam, towardSource: [-12, -16] }));
check(latest(1).result?.cosine === -0.6, "lost the changed direction");
power(latest(1).result, [0, 0, 0]);
work(11, 10);

for (const subscription of [...subscriptions, ...placements])
  check(!subscription.failure, "lost a spot reader");
result(world.dispose());
power(original.result, nominal);

if (false) {
  // @ts-expect-error Display exposure does not supply beam-normal irradiance.
  reflectAt({ unit: "stops", value: 2 }, 0.5, 1.5);
  const other = Symbol("Foreign carrier");
  // @ts-expect-error This normal belongs to the selected print carrier.
  reflectSpot({ id: other, x: 0, y: 0, angle: 0 }, spots[0], beamAt(8), 1.5);
}
