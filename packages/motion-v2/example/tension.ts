import {
  accepted,
  createTimedWorld,
  axialForce,
  bonded,
  overload,
  regionId,
  type Interval,
  type Quantity,
} from "@promptctl/candymotion";
import { testPull } from "./drive-load.js";
import { result } from "./result.js";
import { amber, breaks, outward } from "./jet.js";

const a = regionId(),
  b = regionId();
const upper = Symbol("upper"),
  lower = Symbol("lower");
const newtons = (value: number): Quantity<"N"> => ({ unit: "N", value });
const vector = (x: number, y = 0) => ({ x: newtons(x), y: newtons(y) });
for (const ms of [5, 10]) {
  const tick = { unit: "simulation tick" as const, value: 0 };
  const interval: Interval = {
    get start() {
      tick.value = 1;
      return tick;
    },
    get end() {
      tick.value = 2;
      return tick;
    },
    step: { unit: "simulation ms", value: ms },
  };
  for (const x of [9, 10, 12, -12]) {
    const stock = bonded(
      [a, b],
      [
        { key: lower, a, b },
        { key: upper, a, b },
      ],
    );
    const connection = stock.bonds[1]!.id;
    const reads: string[] = [];
    let tests = 0;
    const row = { unit: "N" as const, value: 0 };
    const measure = (name: string, n: number) => {
      reads.push(name);
      row.value = n;
      return row;
    };
    const selected = {
      actuator: amber,
      force: {
        get x() {
          return measure("x", x);
        },
        get y() {
          return measure("y", 0);
        },
        get target(): never {
          throw Error("queried a mechanical destination");
        },
      },
    };
    const failure = overload(
      { connection, axis: outward },
      selected,
      interval,
      (pull) => {
        tests++;
        return breaks(pull);
      },
    );
    if (reads.join() !== "x,y" || tests !== 1 || !!failure !== (x === 12))
      throw Error("wrong applied pull");
    if (
      failure &&
      (failure.connection !== connection ||
        failure.actuator !== amber ||
        failure.pull.unit !== "N" ||
        failure.pull.value !== 12 ||
        failure.interval.start.value !== 1 ||
        failure.interval.end.value !== 2 ||
        failure.interval.step.value !== ms ||
        stock.without(failure.connection).bonds[0]!.key !== lower)
    )
      throw Error("wrong bridge");
  }
}
// No body, application point or native module is needed to sample a
// bridge at the actual time of the pull.
{
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 5 });
  const stock = bonded(
    [a, b],
    [
      { key: upper, a, b },
      { key: lower, a, b },
    ],
  );
  const row = result(w.install({ id: Symbol(), initial: stock }, (g) => g));
  const selected = stock.bonds[0]!.id;
  result(w.time.advance(360000));
  const [trial] = result(
    w.edit(
      (d) =>
        [
          testPull(
            d,
            accepted(row, (g) => g.bonds.find((p) => p.id === selected)?.id),
            {
              actuator: amber,
              force: vector(12),
              capture: ({ x, y }) => vector(x.value, y.value),
            },
            outward,
            breaks,
            () => undefined,
          ).trial,
        ] as const,
    ),
  );
  result(w.time.advance(1));
  const measured = result(w.read(trial))!.failure!;
  if (
    measured.connection !== selected ||
    measured.interval.start.value !== 360000 ||
    measured.interval.end.value !== 360001 ||
    measured.pull.value !== 12 ||
    w.time.wake
  )
    throw Error("missed the timed pull");
  result(w.dispose());
}
for (const [a, b, x, y] of [
  [3, 4, 14, 2],
  [1.41, 1.88, 14, 2],
  [5, 12, -22, 20],
  [0.65, 1.56, -22, 20],
] as const) {
  const pull = axialForce(vector(x, y), { ...outward, x: a, y: b });
  if (pull.value !== 10 || breaks(pull))
    throw Error("a rescaled axis broke a tie");
}
const diagonal = { ...outward, x: 3, y: 4 };
if (
  axialForce(vector(6, 8), diagonal).value !== 10 ||
  axialForce(vector(-6, 17), diagonal).value !== 10 ||
  breaks(axialForce(vector(6, 8), { ...outward, x: 3 * 0.7, y: 4 * 0.7 })) ||
  !breaks(axialForce(vector(10.000000000000002), outward)) ||
  !breaks(axialForce(vector(14.000000000000002, 2), diagonal)) ||
  axialForce(vector(0, 12), outward).value !== 0 ||
  axialForce(vector(-12), outward).value !== -12
)
  throw Error("signed component");
function reject(test: () => unknown) {
  try {
    test();
  } catch (e) {
    if (e instanceof TypeError || e instanceof RangeError) return;
    throw e;
  }
  throw Error("unusable measurement");
}
const impulse = { unit: "N s", value: 12 } as const;
// @ts-expect-error An impulse cannot establish force.
reject(() => axialForce({ x: impulse, y: impulse }, outward));
// @ts-expect-error A display direction is not in the mechanical frame.
reject(() => axialForce(vector(12), { ...outward, frame: "display" }));
reject(() => axialForce(vector(12), { ...outward, x: 0 }));
reject(() => axialForce(vector(Infinity), outward));
// @ts-expect-error JavaScript can supply a numeric string in an otherwise valid force.
reject(() => axialForce(vector("12"), outward));
// @ts-expect-error The world direction also requires actual numbers.
reject(() => axialForce(vector(12), { ...outward, x: "1" }));
