import {
  bearingCosine,
  createTimedWorld,
  incidentLight,
  projectIrradiance,
  reflectAt,
  sampleField,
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
near(projectIrradiance(reference.normal, 0.5).value, 4);
near(projectIrradiance(reference.normal, -0.5).value, 0);
refuses(() => projectIrradiance(reference.normal, 1 + Number.EPSILON));
refuses(() => projectIrradiance({ unit: "W/m²", value: -1 }, -1));

// A bare meter and a coated face both receive the original normal irradiance.
function meter(reading: IncidentLight, normal: Bearing) {
  let sum = 0;
  for (const path of reading.paths) {
    check(path.normal.unit === "W/m²", "beam units");
    const cosine = bearingCosine(normal, path.towardSource);
    const incident = projectIrradiance(path.normal, cosine);
    check(incident.unit === "W/m²", "face units");
    near(reflectAt(path.normal, cosine, 1.5).incident.value, incident.value);
    sum += incident.value;
  }
  return sum;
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
const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
const revision = world.revision;
inspect([upper, lower], 0, 0);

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
check(
  world.time.wake === undefined && world.revision === revision,
  "meter woke physics",
);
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
