import {
  directionalSource,
  incidentLight,
  reflectBand,
  Region,
  type Bearing,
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
  const sum = samples.find((r) => r.band === clear)!.result!;
  near(sum.reflected.value, 0.676746851208851);
  const first = sum.contributions.find((c) => c.aperture === a)!;
  near(first.reflected.value, turned ? 0.356746851208851 : 0.32);
  const smoked = samples.find((r) => r.band === amber)!.result!;
  near(smoked.reflected.value, turned ? 0.516746851208851 : 0.498373425604426);
  near(smoked.contributions.find((c) => c.aperture === b)!.normal.value, 4);
  const shadow = illuminateInk(
    mark,
    tick(7),
    1.5,
    [strip],
    [place(sheet, pose, "opaque")],
  );
  near(shadow[0]!.result!.reflected.value, first.reflected.value);
}
