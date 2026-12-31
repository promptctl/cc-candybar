import {
  directionalSource,
  incidentLight,
  materialFrame,
  reflectBand,
  sampleField,
  Region,
  type Bearing,
  type IncidentPath,
  type ReceivedBeam,
} from "@promptctl/candymotion";
import {
  amber,
  blue,
  captureBands,
  clear,
  recordRows,
} from "./filter-bands.js";
import { place } from "./glass-path.js";
import { illuminateInk } from "./lit-mark.js";
import { closeTo } from "./light-probe.js";
import { point, tick } from "./source-field.js";
import { stencil } from "./stencil.js";

function check(value: unknown, why: string): asserts value {
  if (!value) throw Error(why);
}
const near = (actual: number, expected: number) =>
  closeTo(actual, expected, 1e-12);
const east = [1, 0] as const;
const sixty = [1, Math.sqrt(3)] as const;
const a = Symbol("lamp"),
  b = Symbol("lamp");
function beam(source: symbol, towardSource: Bearing, value = 8): ReceivedBeam {
  return {
    source,
    aperture: undefined,
    towardSource,
    normal: { unit: "W/m²", value },
  };
}
const left = beam(a, east),
  right = beam(b, sixty);
function refuses(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("invalid selection accepted");
}
const finite = { ...left, aperture: Symbol() };
refuses(() => reflectBand(east, 1.5, [left, left]));
refuses(() => reflectBand(east, 1.5, [finite, finite]));
refuses(() => reflectBand(east, 1.5, [finite, left]));
refuses(() => reflectBand(east, 1.5, [left, finite]));
refuses(() => reflectBand(east, 0, []));
const both = reflectBand(east, 1.5, [left, right])!;
near(both.contributions[0]!.reflected.value, 0.32);
near(both.contributions[1]!.incident.value, 4);
near(both.contributions[1]!.reflected.value, 0.356746851208851);
near(both.reflected.value, 0.676746851208851);
near(reflectBand(east, 1.5, [beam(a, east, 16)])!.reflected.value, 0.64);
const equal = reflectBand(east, 1.5, [left, beam(b, east)])!;
check(
  equal.contributions.length === 2 && equal.contributions[1]!.source === b,
  "combined equal lights",
);
near(equal.reflected.value, 0.64);
near(reflectBand(east, 1.5, [left, beam(b, [-1, 0])])!.reflected.value, 0.32);
check(
  !reflectBand(east, 1.5, []) &&
    reflectBand(east, 1.5, [beam(a, east, 0)])?.reflected.value === 0,
  "lost selected darkness",
);

// Change row order and overwrite all borrowed coordinates after each visit.
function* packed() {
  const values = new Float64Array([1, Math.sqrt(3), 8, 1, 0, 8]);
  const xy: [number, number] = [0, 0];
  const power = { unit: "W/m²" as const, value: 0 };
  const row = {
    source: b,
    aperture: undefined,
    towardSource: xy,
    normal: power,
    get paint(): never {
      throw Error("observed paint");
    },
  };
  for (const [slot, source] of [b, a].entries()) {
    row.source = source;
    xy[0] = values[slot * 3]!;
    xy[1] = values[slot * 3 + 1]!;
    power.value = values[slot * 3 + 2]!;
    yield row;
    xy.fill(NaN);
    power.value = NaN;
  }
}
const alternate = reflectBand(east, 1.5, packed())!;
const spotAtOrigin = directionalSource(point(0, 0), east);
// One cursor supplies both ends of a strip. Advancing the index invalidates
// the preceding row. A custom map method must not choose the sample set.
const reads = { origin: 0, power: 0, direction: 0, aperture: 0 };
let selected = a;
const cursor: IncidentPath = {
  kind: "finite",
  get aperture() {
    reads.aperture++;
    return selected;
  },
  get from() {
    reads.origin++;
    return point(selected === a ? 1 : 2, 0);
  },
  get normal() {
    reads.power++;
    return left.normal;
  },
  get towardSource() {
    reads.direction++;
    return east;
  },
};
const endpoints: IncidentPath[] = [];
for (const [i, id] of [a, b].entries()) {
  Object.defineProperty(endpoints, i, {
    get() {
      selected = id;
      return cursor;
    },
  });
}
const stripRows = Object.assign(endpoints, { map: () => [] });
const borrowed = illuminateInk(
  spotAtOrigin,
  tick(7),
  1.5,
  [
    {
      sample: (at, when) => ({ source: a, at, when, paths: stripRows }),
    },
  ],
  [],
);
check(
  Object.values(reads).every((n) => n === 2),
  "re-read a borrowed aperture",
);
for (const { result } of borrowed.readings) {
  check(
    result?.contributions[0]?.aperture === a &&
      result.contributions[1]?.aperture === b,
    "lost strip identity",
  );
  near(result.reflected.value, 0.64);
}
let samples = 0;
const parallel = illuminateInk(
  spotAtOrigin,
  tick(7),
  1.5,
  [
    {
      sample: (at, when) => ({
        source: b,
        at,
        when,
        paths: [
          {
            kind: "parallel",
            towardSource: east,
            get normal() {
              return { unit: "W/m²" as const, value: 8 * ++samples };
            },
          },
        ],
      }),
    },
  ],
  [],
);
for (const { result } of parallel.readings) near(result!.reflected.value, 0.32);
check(samples === 1, "one aperture produced three different powers");
function* lamps() {
  for (const row of packed()) {
    yield {
      sample: (at: typeof spotAtOrigin.at, when: ReturnType<typeof tick>) => ({
        at,
        when,
        source: row.source,
        paths: [
          {
            kind: "parallel" as const,
            towardSource: row.towardSource,
            normal: row.normal,
          },
        ],
      }),
    };
  }
}
const lit = illuminateInk(spotAtOrigin, tick(5), 1.5, lamps(), []);
for (const { result } of lit.readings)
  near(result!.reflected.value, both.reflected.value);
check(
  alternate.reflected.value === both.reflected.value &&
    alternate.contributions[0]!.source === b &&
    alternate.contributions[0]!.towardSource[1] === Math.sqrt(3) &&
    alternate.contributions[1]!.normal.value === 8,
  "lost independent packed beams",
);
const large = beam(a, east, 2 ** 54);
const small = Array.from({ length: 4 }, () => beam(Symbol(), east, 1));
const reference = reflectBand(east, 1.5, [beam(a, east, 2 ** 54 + 4)])!;
for (const order of [
  [large, ...small],
  [...small, large],
]) {
  check(
    reflectBand(east, 1.5, order)!.reflected.value ===
      reference.reflected.value,
    "lost dim companions",
  );
}

// Two equally bright apertures exchange roles on a 60 degree turn.
const strip = incidentLight({
  kind: "strip",
  id: Symbol("strip"),
  apertures: [
    { id: a, at: point(1, 0), intensity: { unit: "W/sr", value: 8 } },
    {
      id: b,
      at: point(1, Math.sqrt(3)),
      intensity: { unit: "W/sr", value: 32 },
    },
  ],
});
const frame = Symbol();
const at = (x: number, y: number) => ({ frame, x, y }) as const;
const shape = new Region(frame, [
  [at(0.49, 0.7), at(0.5, 0.7), at(0.5, 1), at(0.49, 1)],
]);
const sheet = stencil(Symbol(), shape, at(0, 0), 1);
const pose = { x: 0, y: 0, angle: 0 };
const map = materialFrame(at(0, 0), 1);
const moved = { ...pose, x: 2 ** 56 };
const spot = directionalSource(map.world(at(0, 0), moved), east);
const neighbour = map.world(at(1, 0), moved);
check(
  spot.at.x === neighbour.x,
  "test needs indistinguishable rounded positions",
);
const distant = incidentLight({
  kind: "parallel",
  id: a,
  direction: [-1, 0],
  normal: left.normal,
});
for (const wrong of [
  sampleField(distant, spot.at, tick(6)),
  sampleField(distant, neighbour, tick(7)),
]) {
  refuses(() =>
    illuminateInk(spot, tick(7), 1.5, [{ sample: () => wrong }], []),
  );
}
let visits = 0;
const reading = illuminateInk(
  spot,
  tick(7),
  1.5,
  [distant],
  [
    (from, to) => {
      visits++;
      return place(sheet, pose, "opaque")(from, to);
    },
  ],
);
check(
  reading.when.value === 7 && visits === 1 && reading.readings.length === 3,
  "retraced a path per band",
);
const filter = place(
  sheet,
  pose,
  captureBands(
    recordRows({
      [clear]: 0,
      [amber]: Math.LN2 / 0.02,
      [blue]: Math.LN2 / 0.01,
    }),
  ),
);
for (const [normal, turned] of [
  [east, false],
  [sixty, true],
] as const) {
  const mark = directionalSource(point(0, 0), normal);
  const samples = illuminateInk(mark, tick(7), 1.5, [strip], [filter]);
  const sum = samples.readings.find((r) => r.band === clear)!.result!;
  near(sum.reflected.value, 0.676746851208851);
  const first = sum.contributions.find((c) => c.aperture === a)!;
  near(first.reflected.value, turned ? 0.356746851208851 : 0.32);
  const smoked = samples.readings.find((r) => r.band === amber)!.result!;
  near(smoked.reflected.value, turned ? 0.516746851208851 : 0.498373425604426);
  near(smoked.contributions.find((c) => c.aperture === b)!.normal.value, 4);
  const shadow = illuminateInk(
    mark,
    tick(7),
    1.5,
    [strip],
    [place(sheet, pose, "opaque")],
  );
  near(shadow.readings[0]!.result!.reflected.value, first.reflected.value);
}
