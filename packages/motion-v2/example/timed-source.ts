import {
  accepted,
  createTimedWorld,
  directionalSource,
  mountedSource,
  sampleField,
  whole,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import {
  fan,
  point,
  poseAt,
  samePose,
  tick,
  type SourcePlacement,
  type SourceReading,
} from "./source-field.js";

const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 100 });
const id = Symbol("provided arm");
const tip = directionalSource(
  { frame: { local: id } as const, x: 1, y: 0 },
  [1, 0],
);
const initial = { id, x: 2, y: 1, angle: 0, vx: 0 };
const mount = result(w.install({ id, initial }, (pose) => pose));
const watched = result(
  w.install<SourceReading | undefined>(
    {
      id: Symbol("sample"),
      initial: undefined,
    },
    (sample) => sample,
  ),
);
let reads = 0;
const where = point(2, 3);

result(
  w.edit((d) => {
    d.evolve(
      [whole(watched, Object.is)],
      {
        initial: 0,
        evolve(prior, pose: SourcePlacement | undefined, interval) {
          reads++;
          const reading =
            pose &&
            sampleField(fan(mountedSource(pose, tip)), where, interval.start);
          return { next: prior, output: [reading], needs: [] };
        },
      },
      [0],
      [accepted(mount, poseAt, samePose)],
      (pose) => pose,
    );
    d.at(tick(9), "turn fan", mount, ({ id, x, y, vx }) => ({
      id,
      x,
      y,
      vx,
      angle: Math.PI / 2,
    }));
  }),
);
const samples: SourceReading[] = [];
result(
  w.watch(
    [accepted(watched, (value) => value, Object.is)],
    (value) => value,
    ({ result: value }) => {
      if (value) samples.push(value);
    },
  ),
);
result(w.time.advance(1));
const before = result(w.read(watched));
if (before?.tick !== 0 || before.inside || reads !== 1)
  throw Error("incorrect initial source sample");
result(
  w.set(mount, {
    ...initial,
    vx: 5,
    get colour(): never {
      throw Error("unselected paint");
    },
  } as typeof initial),
);
if (w.time.wake?.tick.value !== 9 || result(w.read(watched)) !== before)
  throw Error("an unrelated edit changed the source");
result(w.time.advance(8));
if (Number(reads) !== 1 || w.time.tick.value !== 9)
  throw Error("source sampled before the scheduled turn");
result(w.time.advance(1));
const turned = result(w.read(watched));
if (
  turned?.tick !== 9 ||
  !turned.inside ||
  turned.x !== 2 ||
  turned.y !== 2 ||
  turned.v !== 1 ||
  Number(reads) !== 2 ||
  samples.length !== 2 ||
  w.time.wake
)
  throw Error("scheduled change missed its interval");
result(w.time.advance(360_000));
if (Number(reads) !== 2 || result(w.read(watched)) !== turned || w.time.wake)
  throw Error("a steady source kept running");

const direct = fan(directionalSource(point(2, 2), [0, 1]));
const fixed = sampleField(direct, where, tick(9));
if (
  fixed.tick !== turned.tick ||
  fixed.inside !== turned.inside ||
  fixed.x !== turned.x ||
  fixed.y !== turned.y ||
  Math.abs(fixed.u - turned.u) > 1e-12 ||
  Math.abs(fixed.v - turned.v) > 1e-12
)
  throw Error("supplied pose differs from a direct source");
try {
  // @ts-expect-error A physical field is never sampled at host time.
  sampleField(direct, where, { unit: "host ms", value: 900 });
  throw Error("accepted host time");
} catch (error) {
  if (!(error instanceof RangeError)) throw error;
}
result(w.dispose());
