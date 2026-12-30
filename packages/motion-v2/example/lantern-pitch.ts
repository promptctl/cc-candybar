import {
  accepted,
  closedPolyline,
  createTimedWorld,
  pitchSites,
  polyline,
  whole,
  type ClosedPolyline,
  type Polyline,
  type Quantity,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const frame = Symbol("registration");
const A = Symbol("rail start");
const B = Symbol("rail corner");
const C = Symbol("rail end");
const metres = (value: number): Quantity<"m"> => ({ unit: "m", value });
const rail = polyline(frame, [
  { id: A, at: { frame, x: 0, y: 0 } },
  { id: B, at: { frame, x: 2, y: 0 } },
  { id: C, at: { frame, x: 2, y: 1 } },
]);
const openReading: Polyline<typeof frame> = {
  length: rail.length,
  sample: rail.sample,
};
if (openReading.sample(metres(2.5)).at.y !== 0.5)
  throw Error("the measurement-only path reader lost its position");
const run = (origin: number, pitch: number) =>
  Object.freeze([
    ...pitchSites(rail, {
      origin: metres(origin),
      pitch: metres(pitch),
      end: "include",
    }),
  ]);

function equals(sites: ReturnType<typeof run>, expected: string) {
  const actual = sites.map(({ distance }) => distance.value).join();
  if (actual !== expected) throw Error(`expected ${expected} m, got ${actual}`);
}
equals(run(0.25, 1), "0.25,1.25,2.25");
equals(run(0.25, 0.75), "0.25,1,1.75,2.5");
const borrowed = { unit: "m" as const, value: 0 };
const supplied = pitchSites(rail, {
  get origin() {
    borrowed.value = 0.25;
    return borrowed;
  },
  get pitch() {
    borrowed.value = 0.75;
    return borrowed;
  },
  end: "include",
});
borrowed.value = 3;
equals([...supplied], "0.25,1,1.75,2.5");
equals(run(0, 1.2), "0,1.2,2.4");
equals(run(0, 1.5), "0,1.5,3");
const roundedCorner = run(0, 2 / 3)[3]!;
if (
  roundedCorner.distance.value !== 2 ||
  roundedCorner.sample.tangent[0] !== 1 ||
  roundedCorner.sample.span.from !== A ||
  roundedCorner.sample.span.to !== B ||
  rail.sample(roundedCorner.distance).tangent[1] !== 1
)
  throw Error("formatting the station changed its selected side of the corner");

const loop = closedPolyline(frame, [
  { id: A, at: { frame, x: 0, y: 0 } },
  { id: B, at: { frame, x: 4, y: 0 } },
  { id: C, at: { frame, x: 4, y: 3 } },
  { id: Symbol("last corner"), at: { frame, x: 0, y: 3 } },
]);
const closedReading: ClosedPolyline<typeof frame> = {
  length: loop.length,
  sample: loop.sample,
};
if (closedReading.sample(metres(-1)).left[0] !== 1)
  throw Error("the measurement-only rail reader lost its left normal");
const lap = (pitch: number) => [
  ...pitchSites(loop, {
    origin: metres(0),
    pitch: metres(pitch),
    end: "exclude",
  }),
];
if (
  lap(2)
    .map(({ distance }) => distance.value)
    .join() !== "0,2,4,6,8,10,12"
)
  throw Error("the lap placed a second seam");
const interior = lap(2.8);
const justBefore = interior.at(-1)!;
if (
  interior.length !== 6 ||
  justBefore.distance.value !== 14 ||
  justBefore.sample.at.y !== 2 ** -50 ||
  justBefore.sample.tangent[1] !== -1 ||
  justBefore.sample.left[0] !== 1 ||
  lap(14 / 3).length !== 3
)
  throw Error("the rounded display moved a station across the lap end");

for (const pitch of [0, -1, NaN, Infinity]) {
  let refused = false;
  try {
    run(0.25, pitch);
  } catch (error) {
    refused =
      error instanceof Error &&
      /positive pitch|finite value/.test(error.message);
  }
  if (!refused) throw Error("invalid pitch accepted");
}
let seamRefused = false;
try {
  [
    ...pitchSites(loop, {
      origin: metres(0),
      pitch: metres(2),
      // @ts-expect-error A raw caller must receive the same closed-lap refusal.
      end: "include",
    }),
  ];
} catch (error) {
  seamRefused =
    error instanceof RangeError &&
    /excludes the lap endpoint/.test(error.message);
}
if (!seamRefused)
  throw Error("a closed path accepted the duplicated lap endpoint");

const w = createTimedWorld(Symbol("registration marks"), {
  unit: "simulation ms",
  value: 10,
});
const initial = run(0.25, 1);
const definition = result(
  w.install({ id: Symbol("pitch"), initial: metres(1) }, (v) =>
    Object.freeze({ ...v }),
  ),
);
const layout = result(
  w.install({ id: Symbol("placement suggestions"), initial }, (v) => v),
);
let calculations = 0;
result(
  w.edit((d) => [
    d.derive(
      whole(layout, Object.is),
      (size: number) => {
        calculations++;
        return run(0.25, size);
      },
      ["pitch"],
      { pitch: accepted(definition, (v) => v.value, Object.is) },
      (size) => size,
    ),
  ]),
);
result(w.calculate());
const name = Symbol("registration A");
const reused = Symbol("registration B");
const keep = result(
  w.install({ id: name, initial: result(w.read(layout))[0]! }, (v) => v),
);
const departed = result(
  w.install({ id: reused, initial: result(w.read(layout))[1]! }, (v) => v),
);
const peer = result(
  w.install(
    { id: Symbol("registration C"), initial: result(w.read(layout))[2]! },
    (v) => v,
  ),
);
const first = result(w.read(keep));
const local = calculations;
result(w.set(definition, metres(1)));
result(w.calculate());
if (calculations !== local || w.time.wake)
  throw Error("an equal pitch copy scheduled work");
result(w.set(definition, metres(0.75)));
result(w.calculate());
const plan = result(w.read(layout));
equals(plan, "0.25,1,1.75,2.5");
const [added] = result(
  w.edit((d) => {
    d.withdraw(departed);
    d.withdraw(peer);
    return [d.install({ id: reused, initial: plan[2]! }, (v) => v)] as const;
  }),
);
if (
  calculations !== local + 1 ||
  result(w.read(keep)) !== first ||
  result(w.read(added)).distance.value !== 1.75 ||
  w.read(departed).accepted ||
  w.set(departed, plan[0]!).accepted ||
  w.read(peer).accepted ||
  w.time.tick.value ||
  w.time.wake
)
  throw Error(
    "the resampled layout altered material identity or requested physics",
  );
result(w.dispose());
