import {
  accepted,
  cone,
  createTimedWorld,
  directionalSource,
  mountedSource,
  radialField,
  sampleField,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { closeTo, meter } from "./light-probe.js";
import { result } from "./result.js";
import { point, tick } from "./source-field.js";

const probe = point(0, 0);
const read = meter(probe, [1, 1]);
const power = radialField(point(1, 0), (distance) => ({
  unit: "W/sr" as const,
  value: 8 / (1 + distance.value ** 2),
}));

function inspect(packed: boolean) {
  const id = Symbol("inspection arm");
  const tip = { frame: { local: id }, x: 1, y: 0 } as const;
  const w = createTimedWorld(Symbol(), step);
  const angle = packed ? new Float64Array([0, Math.PI / 2]) : [0, Math.PI / 2];
  function placement(row: number, inward: boolean) {
    return {
      get angle() {
        return angle[row]!;
      },
      inward,
      get label(): never {
        throw Error("paint became an input");
      },
    };
  }
  const arm = result(
    w.install<{ angle: number; inward: boolean }>(
      { id, initial: placement(0, true) },
      ({ angle, inward }) => Object.freeze({ angle, inward }),
    ),
  );
  const readings: Array<number | undefined> = [];
  const observer = result(
    w.watch(
      [
        accepted(
          arm,
          (v) => v,
          (a, b) => a.angle === b.angle && a.inward === b.inward,
        ),
      ],
      ({ angle, inward }) =>
        mountedSource(
          { id, x: 0, y: 0, angle },
          directionalSource(tip, [inward ? -1 : 1, 0]),
        ),
      ({ result: lamp, tick }) => {
        const intensity = sampleField(power, lamp.at, tick);
        readings.push(
          cone(lamp, 0.9)(probe)
            ? read(id, lamp.at, intensity, tick).irradiance.value
            : undefined,
        );
      },
    ),
  );
  result(w.set(arm, placement(1, true)));
  result(w.set(arm, placement(1, true)));
  result(w.set(arm, placement(1, false)));
  angle[1] = 0;
  if (
    observer.failure ||
    readings.length !== 3 ||
    readings[2] !== undefined ||
    w.time.wake ||
    result(w.read(arm)).angle !== Math.PI / 2
  )
    throw Error("unrelated update, retained placement or aiming");
  closeTo(readings[0]!, 8 / Math.SQRT2, 1e-12);
  closeTo(readings[1]!, 8 / (3 * Math.SQRT2), 1e-12);
  result(w.dispose());
}
inspect(false);
inspect(true);

// A fixture may reuse the setup rows and lend one field reading at a time.
{
  const at = { frame: "world" as const, x: 0, y: 0 };
  const normal: [number, number] = [1, 0];
  const measure = meter(at, normal);
  at.x = 3;
  normal[0] = -1;
  let samples = 0;
  const reading = measure(
    Symbol(),
    point(2, 0),
    {
      unit: "W/sr",
      get value() {
        return ++samples === 1 ? 8 : 0;
      },
    },
    tick(2),
  );
  if (
    samples !== 1 ||
    reading.intensity.value !== 8 ||
    reading.irradiance.value !== 2
  )
    throw Error("borrowed data changed the measurement");
}
