import {
  accepted,
  createTimedWorld,
  sampleField,
  type Tick,
} from "@promptctl/candymotion";
import { appointCoil, type CoilCurrent } from "./coil-schedule.js";
import { ms, step } from "./drive.js";
import { coilField } from "./magnetic-field.js";
import { probePoint } from "./magnetic-reading.js";
import { result } from "./result.js";

const world = createTimedWorld(Symbol("Two passive coil probes"), step);
const [left, right] = result(
  world.edit(
    (draft) =>
      [
        draft.install<CoilCurrent>({ id: Symbol("Left supply"), initial: 0 }),
        draft.install<CoilCurrent>({ id: Symbol("Right supply"), initial: 0 }),
      ] as const,
  ),
);
const when: Tick = { unit: "simulation tick", value: 40 };
const [cancelLeft] = result(
  world.edit((draft) => {
    const [, , reversal] = appointCoil(draft, left, when);
    appointCoil(draft, right, when);
    return [reversal] as const;
  }),
);

type Reading = readonly [tick: number, amps: CoilCurrent, flux: number];
function record(current: typeof left) {
  const readings: Reading[] = [];
  const watcher = result(
    world.watch(
      [accepted(current)],
      (amps) => amps,
      ({ tick, result: amps }) => {
        const field = coilField(
          { at: probePoint(-0.25, 0.125), angle: 0 },
          { unit: "A", value: amps },
        );
        const sample = sampleField(field, probePoint(0.5, 0.125), tick)!;
        readings.push([tick.value, amps, sample.x.value]);
      },
    ),
  );
  return { readings, watcher };
}

const a = record(left);
const b = record(right);
result(world.time.elapse(ms(397)));
if (a.readings.length !== 1 || b.readings.length !== 1)
  throw Error("a passive coil sampled ahead of its declared boundary");
result(world.time.elapse(ms(3)));
result(world.time.advance(2));
result(world.withdraw(cancelLeft));
result(world.time.advance(300));

function match(actual: readonly Reading[], expected: readonly Reading[]) {
  const equal = actual.every(([tick, amps, flux], i) => {
    const other = expected[i];
    return (
      other &&
      tick === other[0] &&
      amps === other[1] &&
      Math.abs(flux - other[2]) < 1e-12
    );
  });
  if (actual.length !== expected.length || !equal)
    throw Error("switching one drive changed the wrong accepted probe");
}
const common = [
  [0, 0, 0],
  [40, 1, 0.25],
  [41, 2, 0.5],
] as const;
match(a.readings, [...common, [45, 0, 0]]);
match(b.readings, [...common, [44, -2, -0.5], [45, 0, 0]]);
if (world.time.wake || result(world.inspect()).scheduled.length)
  throw Error("the passive coils retained recurring work");
a.watcher.unsubscribe();
b.watcher.unsubscribe();
result(world.dispose());
