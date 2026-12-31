import {
  accepted,
  bearingCosine,
  createTimedWorld,
  incidentLight,
  inverseSquare,
  materialFrame,
  projectIrradiance,
  radialField,
  reflectAt,
  sampleField,
  sumIrradiance,
  type Aperture,
  type Bearing,
  type IncidentLight,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function near(actual: number, expected: number) {
  check(
    Math.abs(actual - expected) < 1e-12,
    `expected ${expected}, got ${actual}`,
  );
}
function refuses(action: () => unknown) {
  try {
    action();
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) return;
    throw error;
  }
  throw Error("invalid light accepted");
}

const point = (x: number, y: number): Point<"world"> => ({
  frame: "world",
  x,
  y,
});
const watts = (value: number): Quantity<"W/sr"> => ({ unit: "W/sr", value });
const when: Tick = { unit: "simulation tick", value: 5 };
const strip = Symbol("inspection lamp");
const top = Symbol("aperture");
const bottom = Symbol("aperture");
const reference = {
  kind: "parallel" as const,
  id: Symbol("reference"),
  direction: [2, 0] as const,
  normal: { unit: "W/m²" as const, value: 8 },
  get at(): never {
    throw Error("a distant beam has no position");
  },
};
const beam = incidentLight(reference);
function alternateStorage(x: number): Bearing {
  return Object.assign([x, 0] as const, {
    [Symbol.iterator]: () => [0, 1].values(),
  });
}
function parallel(x: number) {
  return incidentLight({
    kind: "parallel",
    id: reference.id,
    normal: reference.normal,
    direction: alternateStorage(x),
  });
}
near(meter(sampleField(parallel(1), point(1, 0), when), [-1, 0]), 8);
near(meter(sampleField(beam, point(1, 0), when), alternateStorage(-1)), 8);
refuses(() => parallel(0));
refuses(() => bearingCosine(alternateStorage(0), [1, 0]));
near(projectIrradiance(reference.normal, 0.5).value, 4);
near(projectIrradiance(reference.normal, -0.5).value, 0);
refuses(() => projectIrradiance(reference.normal, 1 + Number.EPSILON));
refuses(() => projectIrradiance({ unit: "W/m²", value: -1 }, -1));

// A bare meter and a coated face both receive the original normal irradiance.
function meter(reading: IncidentLight, normal: Bearing) {
  const terms = [];
  for (const path of reading.paths) {
    check(path.normal.unit === "W/m²", "beam units");
    const cosine = bearingCosine(normal, path.towardSource);
    const incident = projectIrradiance(path.normal, cosine);
    check(incident.unit === "W/m²", "face units");
    near(reflectAt(path.normal, cosine, 1.5).incident.value, incident.value);
    terms.push(incident);
  }
  return sumIrradiance(terms).value;
}

function from(reading: IncidentLight, id: symbol) {
  const path = reading.paths.find(
    (p) => p.kind === "finite" && p.aperture === id,
  );
  check(path?.kind === "finite", "lost an aperture");
  return path;
}

function inspect(
  apertures: readonly [Aperture, Aperture],
  x: number,
  y: number,
) {
  const field = incidentLight({ kind: "strip", id: strip, apertures });
  const centre = point(x, y);
  const spot = incidentLight({
    kind: "point",
    id: Symbol(),
    at: centre,
    intensity: watts(8),
  });
  const facing = [-1, 0] as const;
  for (const [distance, single, before, after] of [
    [1, 8, 5.12, 4.096],
    [2, 2, 128 / 73, 1.6417826675183251],
  ] as const) {
    const probe = point(x + distance, y);
    const reading = sampleField(field, probe, when);
    check(
      reading.at.x === probe.x &&
        reading.at.y === y &&
        reading.when.value === 5,
      "sample location and time",
    );
    check(
      reading.source === strip && reading.paths.length === 2,
      "strip identity",
    );
    near(from(reading, top).normal.value, before / 2);
    near(from(reading, bottom).normal.value, before / 2);
    near(meter(reading, facing), after);
    near(meter(sampleField(spot, probe, when), facing), single);
    near(meter(sampleField(beam, probe, when), facing), 8);
    near(meter(sampleField(beam, probe, when), [1, 0]), 0);
  }
  refuses(() => sampleField(spot, centre, when));
  const midpoint = sampleField(field, centre, when);
  for (const path of midpoint.paths) near(path.normal.value, 64 / 9);
  const first = sampleField(field, point(x + 1, y), when);
  for (const sign of [1, -1]) {
    const normal = [0, sign] as const;
    near(bearingCosine(normal, from(first, top).towardSource), 0.6 * sign);
    near(bearingCosine(normal, from(first, bottom).towardSource), -0.6 * sign);
    near(meter(first, normal), 1.536);
  }
  const high = sampleField(field, point(x + 1, y + 0.75), when);
  near(from(high, top).normal.value, 4);
  near(from(high, bottom).normal.value, 16 / 13);
  near(meter(high, facing), 4 + 32 / (13 * Math.sqrt(13)));
  return { field, high };
}

const upper = { id: top, at: point(0, 0.75), intensity: watts(4) };
const lower = { id: bottom, at: point(0, -0.75), intensity: watts(4) };
const { field: installed } = inspect([upper, lower], 0, 0);

// This metre drawing shares the world's axes and origin. Preserve its
// constructed points when declaring their world coordinates.
const sheet = materialFrame({ frame: Symbol(), x: 2 ** 56, y: 0 }, 1);
const far = (x: number): Point<"world"> => ({
  ...sheet.material(sheet.local(x, 0)),
  frame: "world",
});
const origin = far(0);
const probe = far(1);
check(
  probe.x === origin.x,
  "control must lose separation on plain subtraction",
);
const scalar = radialField(origin, inverseSquare(watts(8)));
const spot = incidentLight({
  kind: "point",
  id: Symbol(),
  at: origin,
  intensity: watts(8),
});
near(sampleField(scalar, probe, when).value, 8);
near(meter(sampleField(spot, probe, when), [-1, 0]), 8);
refuses(() => sampleField(scalar, origin, when));

// The backing store lends one position for both selected rows. Move the
// top aperture to the far end and supply the selected rows in reverse.
for (const unrelated of [0, 32, 64]) {
  const data = new Float64Array(2 * (unrelated + 2));
  const last = data.length - 2;
  data.set([16, -8.75], 0);
  data.set([16, -7.25], last);
  const cursor = { frame: "world" as const, x: 0, y: 0 };
  let visits = 0;
  function select(id: symbol, address: number): Aperture {
    return {
      id,
      intensity: watts(4),
      get at() {
        visits++;
        cursor.x = data[address]!;
        cursor.y = data[address + 1]!;
        return cursor;
      },
    };
  }
  const { field, high } = inspect(
    [select(bottom, 0), select(top, last)],
    16,
    -8,
  );
  data.fill(0);
  cursor.x = cursor.y = 0;
  near(from(high, top).from.y, -7.25);
  near(from(high, bottom).from.y, -8.75);
  near(meter(sampleField(field, point(17, -8), when), [-1, 0]), 4.096);
  check(visits === 2, "only the selected origins should be borrowed once");
}
// A live observer samples the accepted probe. Moving it changes its reading
// without requesting physical work or changing the source.
const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
const position = world.install({ id: Symbol(), initial: 1 });
check(position.accepted, "install distance");
const revision = world.revision;
const seen: number[] = [];
const observer = world.watch(
  [accepted(position.result, (x) => x)],
  (x) => point(x, 0),
  ({ result: at, tick }) =>
    seen.push(meter(sampleField(installed, at, tick), [-1, 0])),
);
check(observer.accepted && world.revision === revision, "attach meter");
check(world.set(position.result, 2).accepted, "move meter");
const quiet = world.time.advance(360_000);
check(
  quiet.accepted &&
    !quiet.transfers.length &&
    !world.time.wake &&
    world.revision === revision + 1 &&
    seen.length === 2 &&
    !observer.result.failure,
  "meter woke physics or missed a reading",
);
near(seen[0]!, 4.096);
near(seen[1]!, 1.6417826675183251);
observer.result.unsubscribe();
check(world.dispose().accepted, "world disposal");

refuses(() =>
  incidentLight({ kind: "strip", id: strip, apertures: [upper, upper] }),
);
refuses(() =>
  incidentLight({
    kind: "parallel",
    id: strip,
    normal: reference.normal,
    direction: [0, 0],
  }),
);
refuses(() => incidentLight({ kind: "point", ...upper, intensity: watts(-1) }));
refuses(() => {
  incidentLight({
    kind: "parallel",
    id: strip,
    direction: [1, 0],
    // @ts-expect-error Parallel light specifies irradiance.
    normal: watts(8),
  });
});
refuses(() => {
  // @ts-expect-error A strip needs at least two apertures.
  incidentLight({ kind: "strip", id: strip, apertures: [upper] });
});
refuses(() => {
  // @ts-expect-error Project pixels into world space first.
  sampleField(beam, { frame: "pixel", x: 0, y: 0 }, when);
});
refuses(() => {
  // @ts-expect-error A physical sample takes a simulation instant.
  sampleField(beam, point(0, 0), { unit: "host ms", value: 4 });
});
