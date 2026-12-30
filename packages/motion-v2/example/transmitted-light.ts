import {
  accepted,
  createTimedWorld,
  reflectAt,
  transmit,
  type Location,
  type Quantity,
  type Sample,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}
function same(actual: readonly number[], expected: readonly number[]) {
  check(
    actual.length === expected.length &&
      actual.every((value, i) => value === expected[i]),
    `${actual} differs from ${expected}`,
  );
}
function power(reading: Quantity<"W/m²">, expected: number) {
  check(
    reading.unit === "W/m²" &&
      (expected === 0
        ? reading.value === 0
        : Math.abs(reading.value / expected - 1) < 1e-12),
    `expected ${expected} W/m², read ${reading.value} ${reading.unit}`,
  );
}
function refuses(tryIt: () => unknown) {
  try {
    tryIt();
  } catch (error) {
    check(error instanceof Error, "expected a reported invalid input");
    return;
  }
  throw Error("invalid transmission accepted");
}

const light = (value: number): Quantity<"W/m²"> => ({ unit: "W/m²", value });
const path = (value: number): Quantity<"m"> => ({ unit: "m", value });
const rate = (value: number): Quantity<"1/m"> => ({ unit: "1/m", value });
const half = Math.LN2 / 0.01;
const one = path(0.01);
const two = path(0.02);
const beam = light(8);
const stain = rate(half);
power(transmit(beam, path(0), stain), 8);
power(transmit(beam, one, stain), 4);
power(transmit(beam, two, stain), 2);
power(transmit(beam, two, rate(0)), 8);
const stacked = transmit(transmit(beam, one, stain), one, stain);
power(stacked, 2);
check(stacked.value === transmit(beam, two, stain).value, "layers disagree");

// At normal incidence, the lossless entrance and beam have the same area.
const entrance = reflectAt(beam, 1, 1.5);
const inside = light(entrance.incident.value - entrance.reflected.value);
power(inside, 7.68);
power(transmit(inside, one, stain), 3.84);

for (const invalid of [undefined, path(-1), { unit: "cm", value: 1 }])
  refuses(() => Reflect.apply(transmit, undefined, [beam, invalid, stain]));
refuses(() => transmit(light(-8), one, stain));
refuses(() => transmit(beam, one, rate(-half)));
refuses(() => transmit(beam, path(Infinity), stain));
refuses(() => transmit(beam, one, rate(NaN)));
power(
  transmit(light(Number.MAX_VALUE), path(1), rate(745.1)),
  4.590892186321209e-16,
);
power(
  transmit(light(Number.MAX_VALUE), path(1), rate(750)),
  3.4186460035099125e-18,
);
power(transmit(light(Number.MIN_VALUE), path(1), rate(0.7)), 0);
power(transmit(light(Number.MIN_VALUE), path(1), rate(0.5)), Number.MIN_VALUE);

const clear = Symbol("Printed band");
const amber = Symbol("Printed band");
const blue = Symbol("Printed band");
const bands = [clear, amber, blue] as const;
type Band = (typeof bands)[number];
type Rates = Readonly<Record<Band, number>>;
interface BandRows {
  absorption(band: Band): Quantity<"1/m">;
}
const originalRates: Rates = { [clear]: 0, [amber]: half, [blue]: 2 * half };
function recordRows(values: Rates): BandRows {
  const copy = { ...values };
  return { absorption: (band) => rate(copy[band]) };
}
function packedRows(order: readonly Band[], values: Rates): BandRows {
  const slots = new Map(order.map((band, i) => [band, i]));
  const numbers = Float64Array.from(order, (band) => values[band]);
  const row = { unit: "1/m" as const, value: 0 };
  return {
    absorption(band) {
      const i = slots.get(band);
      check(i !== undefined, "missing packed band");
      const value = numbers[i];
      check(value !== undefined, "missing packed coefficient");
      row.value = value;
      return row;
    },
  };
}
type BandTable = Readonly<Record<Band, Quantity<"1/m">>>;
function captureBands(source: BandRows): BandTable {
  function take(band: Band) {
    const { unit, value } = source.absorption(band);
    if (unit !== "1/m" || !Number.isFinite(value) || value < 0)
      throw RangeError("expected a finite nonnegative coefficient in 1/m");
    return Object.freeze({ unit, value });
  }
  return Object.freeze({
    [clear]: take(clear),
    [amber]: take(amber),
    [blue]: take(blue),
  });
}

function coating(initial: BandRows): Location<BandTable, BandRows> {
  let accepted = captureBands(initial);
  return {
    read: () => accepted,
    retain() {
      const snapshot = accepted;
      return () => snapshot;
    },
    prepare(rows) {
      const proposed = captureBands(rows);
      return {
        read: () => proposed,
        publish() {
          accepted = proposed;
          return undefined;
        },
      };
    },
    retire: () => undefined,
  };
}

function capturePath({ unit, value }: Quantity<"m">) {
  if (unit !== "m" || !Number.isFinite(value) || value < 0)
    throw RangeError("expected a supplied nonnegative path in m");
  return Object.freeze({ unit, value });
}

type BandReading = Readonly<{ band: Band; emerging: Quantity<"W/m²"> }>;
const world = createTimedWorld(Symbol("Stained pane"), {
  unit: "simulation ms",
  value: 10,
});
const distance = result(
  world.install({ id: Symbol("Interior path"), initial: one }, capturePath),
);
const interior = result(
  world.install(
    { id: Symbol("Interior entry"), initial: beam },
    ({ unit, value }) => {
      if (unit !== "W/m²" || !Number.isFinite(value) || value < 0)
        throw RangeError("expected a finite nonnegative interior entry");
      return Object.freeze({ unit, value });
    },
  ),
);
const coefficients = result(
  world.admit(() => coating(recordRows(originalRates))),
);
const camera = result(
  world.install({ id: Symbol("Camera exposure"), initial: 0 }),
);
function sameQuantity<Unit extends string>(
  left: Quantity<Unit>,
  right: Quantity<Unit>,
) {
  return left.unit === right.unit && left.value === right.value;
}

const beamEntry = accepted(interior, (entry) => entry, sameQuantity);
const insideDistance = accepted(distance, (length) => length, sameQuantity);
const readings = new Map<Band, Sample<BandReading>>();
const work = new Map<Band, number>();
const watches = bands.map((band) =>
  result(
    world.watch(
      [
        insideDistance,
        beamEntry,
        accepted(coefficients, (table) => table[band], sameQuantity),
      ],
      (length, entry, coefficient) => {
        work.set(band, (work.get(band) ?? 0) + 1);
        return Object.freeze({
          band,
          emerging: transmit(entry, length, coefficient),
        });
      },
      (sample) => readings.set(band, sample),
    ),
  ),
);
function meter(band: Band) {
  const sample = readings.get(band);
  check(sample?.result.band === band, "the selected band lost its reading");
  return sample;
}
function meters(
  values: readonly [number, number, number],
  evaluations: readonly [number, number, number],
) {
  for (const i of [0, 1, 2] as const)
    power(meter(bands[i]).result.emerging, values[i]);
  same(
    bands.map((band) => work.get(band) ?? 0),
    evaluations,
  );
}

const views: number[] = [];
const view = result(
  world.watch(
    [accepted(camera)],
    (gain) => gain,
    (sample) => {
      views.push(sample.result);
    },
  ),
);
meters([8, 4, 2], [1, 1, 1]);
const saved = meter(amber);
result(
  world.set(coefficients, packedRows([blue, amber, clear], originalRates)),
);
result(world.set(camera, 0.75));
const sameEntry = {
  ...beam,
  get viewGain(): never {
    throw Error("the physical entry reader selected view gain");
  },
};
result(world.set(interior, sameEntry));
result(world.set(distance, path(0.01)));
same(views, [0, 0.75]);
meters([8, 4, 2], [1, 1, 1]);
check(meter(amber) === saved, "repacking or a view edit replaced the reading");

const changedRates = { ...originalRates, [amber]: 3 * half };
result(world.set(coefficients, packedRows([amber, blue, clear], changedRates)));
meters([8, 1, 2], [1, 2, 1]);
const pathRole = Symbol("Physical filter travel");
let proposedLength = 0;
const guard = result(
  world.connect(
    [
      {
        role: pathRole,
        accepts(length: Quantity<"m">) {
          proposedLength = length.value;
          return length.value !== two.value;
        },
      },
    ] as const,
    { [pathRole]: distance },
  ),
);
const priorRevision = world.revision;
const prior = meter(amber);
function longerPath() {
  return world.edit((draft) => {
    draft.set(distance, two);
    draft.set(coefficients, packedRows([blue, clear, amber], originalRates));
  });
}
check(
  !longerPath().accepted && proposedLength === 0.02,
  "guard did not see the proposed path",
);
for (const invalid of [undefined, path(-0.01), { unit: "cm", value: 0 }])
  check(
    !Reflect.apply(world.set, world, [distance, invalid]).accepted,
    "an invalid path was installed",
  );
check(
  world.revision === priorRevision && meter(amber) === prior,
  "invalid travel changed the accepted meter",
);
meters([8, 1, 2], [1, 2, 1]);
result(world.withdraw(guard));
result(longerPath());
meters([8, 2, 0.5], [2, 3, 2]);
check(
  bands.every((band) => meter(band).revision === world.revision),
  "one edit published different physical stamps",
);
result(world.set(distance, path(0)));
meters([8, 8, 8], [3, 4, 3]);
const idle = world.time.advance(360_000);
result(idle);
check(
  idle.transfers.length === 0 && !world.time.wake,
  "a passive meter requested physical work",
);
meters([8, 8, 8], [3, 4, 3]);
// A changing packed author can reuse its coefficient loan after admission.
const authorRates = { ...originalRates };
const loan = { unit: "1/m" as const, value: 0 };
let authorSelections = 0;
const provider: BandRows = {
  absorption(band) {
    authorSelections++;
    loan.value = authorRates[band];
    return loan;
  },
};
result(world.set(coefficients, provider));
const selectedRevision = world.revision;
const afterFirstCapture = authorSelections;
check(afterFirstCapture === 3, "expected one captured reading per band");
meters([8, 8, 8], [3, 4, 3]);
authorRates[amber] = 0;
check(world.revision === selectedRevision, "a provider edit published itself");
result(world.set(distance, one));
check(
  authorSelections === afterFirstCapture,
  "the path edit re-read authored rows",
);
meters([8, 4, 2], [4, 5, 4]);
result(world.set(coefficients, provider));
check(
  authorSelections === 2 * afterFirstCapture,
  "the rate edit did not capture the band rows",
);
meters([8, 8, 2], [4, 6, 4]);
const stableBand = meter(amber);
const stableRevision = world.revision;
authorRates[amber] = -1;
check(
  !world.set(coefficients, provider).accepted,
  "invalid absorption was installed",
);
check(
  world.revision === stableRevision && meter(amber) === stableBand,
  "invalid absorption replaced published state",
);

check(
  [...watches, view].every((watch) => !watch.failure),
  "lost an installed observer",
);
result(world.dispose());
power(saved.result.emerging, 4);

if (false) {
  // @ts-expect-error Presentation gain cannot supply the interior irradiance.
  transmit({ unit: "stops", value: 2 }, one, stain);
  // @ts-expect-error An absent path is a different input from zero metres.
  transmit(beam, undefined, stain);
}
