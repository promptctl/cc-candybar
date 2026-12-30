import {
  createTimedWorld,
  directionalSource,
  inverseSquare,
  materialFrame,
  mountedSource,
  radialField,
  sampleField,
  type DistanceLaw,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { aim } from "./solar-aim.js";
import { mechanics, mount } from "./solar-mechanics.js";
import { lightSpeed } from "./sunshine.js";
import { point, tick } from "./source-field.js";

const watts = (value: number): Quantity<"W/sr"> => ({ unit: "W/sr", value });
const area = { unit: "m²", value: 2 } as const;
function equal(value: number, expected: number) {
  if (!(Math.abs(value - expected) <= Math.abs(expected) * 1e-13))
    throw Error(`Expected ${expected}, got ${value}`);
}

function check(
  centre: Point<"world">,
  near: Point<"world">,
  far: Point<"world">,
) {
  const lamp = radialField(centre, inverseSquare(watts(1)));
  const brighter = radialField(centre, inverseSquare(watts(2)));
  const when = tick(0);
  for (const [field, intensity] of [
    [lamp, 1],
    [brighter, 2],
  ] as const) {
    const n = sampleField(field, near, when),
      f = sampleField(field, far, when);
    if (n.unit !== "W/m²" || f.unit !== "W/m²") throw Error("irradiance units");
    equal(n.value, intensity);
    equal(f.value, intensity / 4);
  }
  try {
    sampleField(lamp, centre, when);
    throw Error("ideal point lamp acquired an arbitrary finite origin reading");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  const soft: DistanceLaw<Quantity<"W/m²">> = ({ value: r }, instant) => ({
    unit: "W/m²",
    value: (instant.value + 1) / (1 + r),
  });
  const second = radialField(centre, soft);
  equal(sampleField(second, centre, when).value, 1);
  equal(sampleField(second, near, when).value, 0.5);
  equal(sampleField(second, far, when).value, 1 / 3);
  equal(sampleField(second, near, tick(3)).value, 2);

  // The established pressure law and receiver consume the measured irradiance.
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
  const [receiverNear, receiverFar, momentumNear, momentumFar] = result(
    w.edit((d) => {
      const n = mount(d, mechanics(0));
      const f = mount(d, mechanics(0));
      aim(d, { at: near, projectedArea: area }, lamp, when, n.port);
      aim(d, { at: far, projectedArea: area }, lamp, when, f.port);
      return [n.port, f.port, n.impulse, f.impulse] as const;
    }),
  );
  const report = w.time.advance(1);
  result(report);
  if (
    report.transfers.length !== 2 ||
    !report.transfers.some((reading) => reading.to === receiverNear) ||
    !report.transfers.some((reading) => reading.to === receiverFar)
  )
    throw Error("pressure did not receive both samples exactly once");
  const nearImpulse = result(w.read(momentumNear));
  const farImpulse = result(w.read(momentumFar));
  equal(nearImpulse, 0.2 / lightSpeed);
  equal(farImpulse, 0.05 / lightSpeed);
  equal(nearImpulse / farImpulse, 4);
  result(w.dispose());
}

check(point(0, 0), point(1, 0), point(2, 0));
const artwork = Symbol("drawing");
const mark = (x: number): Point<typeof artwork> => ({
  frame: artwork,
  x,
  y: 0,
});
const physical = materialFrame(mark(4), 0.5);
const pose = { x: 16, y: -12, angle: Math.PI / 2 };
check(
  physical.world(mark(4), pose),
  physical.world(mark(6), pose),
  physical.world(mark(8), pose),
);

const arm = Symbol("lamp arm");
const head = mountedSource(
  { id: arm, x: -1, y: 2, angle: Math.PI / 2 },
  directionalSource({ frame: { local: arm } as const, x: 1, y: 0 }, [1, 0]),
);
check(head.at, point(-1, 4), point(-1, 5));

const tiny = radialField(point(0, 0), inverseSquare(watts(1e-300)));
equal(sampleField(tiny, point(1e-200, 0), tick(0)).value, 1e100);
const exactOrigin = point(0, 0);
const minimum = Number.MIN_VALUE;
const dim = radialField(exactOrigin, inverseSquare(watts(minimum)));
const stronger = radialField(exactOrigin, inverseSquare(watts(3 * minimum)));
equal(sampleField(dim, point(1.5, 0), tick(0)).value, 0);
equal(sampleField(stronger, point(2.125, 0), tick(0)).value, minimum);
