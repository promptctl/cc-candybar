import {
  Region,
  beginFront,
  bonded,
  centroid,
  connectedRoute,
  createTimedWorld,
  dividePlate,
  mapCut,
  regionId,
  sameSurfacePoint,
  type Bonded,
  type Face,
  type MeasuredBridge,
  type Point,
  type Quantity,
  type Step,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

const time = (value: number): Step => ({ unit: "simulation ms", value });
const mm = (value: number): Quantity<"mm"> => ({ unit: "mm", value });
const speed = (value: number): Quantity<"mm/s"> => ({ unit: "mm/s", value });
const sheet = Symbol("U-shaped stock");
const separated = Symbol("placed piece");
const face: Face<typeof sheet> = {
  representation: sheet,
  domain: "face" as const,
  id: Symbol("original face"),
};
const point = (x: number, y: number): Point<typeof sheet> => ({
  frame: sheet,
  x,
  y,
});
const left = point(1, 5.5);
const right = point(2, 5.5);
const outline = [
  point(0, 0),
  point(3, 0),
  point(3, 5.5),
  point(2, 5.5),
  point(2, 1),
  point(1, 1),
  point(1, 5.5),
  point(0, 5.5),
];
const openMouth = right.x - left.x;
if (openMouth !== 1) throw Error("expected a one millimetre mouth");

function material(reversed: boolean) {
  const source = new Region<typeof sheet>(sheet, [
    reversed ? [...outline].reverse() : outline,
  ]);
  const cut = dividePlate(source, point(1.5, 0), point(1.5, 1));
  const mapping = mapCut<typeof sheet, typeof separated>(
    face,
    separated,
    reversed ? [...cut.parts].reverse() : cut.parts,
    (region) => ({
      frame: separated,
      x: centroid(region).x > 1.5 ? 20 : 0,
      y: 0,
    }),
  );
  const first = mapping.survivors({ face, local: left });
  const last = mapping.survivors({ face, local: right });
  if (first.kind !== "unique" || last.kind !== "unique")
    throw Error("the cut lost one of the original marks");
  const a = mapping.pieceFor(first.value.face);
  const b = mapping.pieceFor(last.value.face);
  const sourceMark = mapping.sourceAt(last.value);
  if (
    !a ||
    !b ||
    a === b ||
    !sourceMark ||
    sourceMark === "new surface" ||
    !sameSurfacePoint(sourceMark, { face, local: right }) ||
    mapping.pieces.length !== 2
  )
    throw Error("the two retained marks lost their material sources");
  const walls = mapping.pieces.map(({ walls }) => {
    const wall = walls[0]!;
    if (
      walls.length !== 1 ||
      mapping.sourceAt({ face: wall.face, local: wall.start }) !== "new surface"
    )
      throw Error("the cut wall lost its own surface");
    return wall.face.id;
  });
  if (walls[0] === walls[1]) throw Error("the two cut walls share one face");
  return { a: cut.idOf(a.region), b: cut.idOf(b.region) };
}

function inspectCoating(reversed: boolean, playback: number) {
  const { a, b } = material(reversed);
  const knee = regionId();
  const toe = regionId();
  const coatingStart = regionId();
  const coatingEnd = regionId();
  const arms = Symbol("left wall");
  const sole = Symbol("base of the U");
  const upper = Symbol("right wall");
  const coating = Symbol("independent coating strip");
  const names = [a, knee, toe, b, coatingStart, coatingEnd];
  const bridges = [
    { key: arms, a, b: knee },
    { key: sole, a: knee, b: toe },
    { key: upper, a: toe, b },
    { key: coating, a: coatingStart, b: coatingEnd },
  ];
  const measures = new Map([
    [arms, 4.5],
    [sole, 1],
    [upper, 4.5],
    [coating, 6],
  ]);
  const stock = bonded(names, bridges);
  function* measured(stock: Bonded): Iterable<MeasuredBridge> {
    const row = { a, b, length: { unit: "mm" as const, value: 0 } };
    const rows = reversed ? [...stock.bonds].reverse() : stock.bonds;
    for (const bond of rows) {
      row.a = bond.a;
      row.b = bond.b;
      row.length.value = measures.get(bond.key)!;
      yield row;
    }
    row.length.value = 500;
  }
  const path = connectedRoute(a, b, measured(stock));
  const alternate = connectedRoute(a, b, [
    { a, b, length: mm(12) },
    ...Array.from(measured(stock), ({ a, b, length }) => ({
      a,
      b,
      length: mm(length.value),
    })),
  ]);
  const cut = stock.without(stock.bonds.find((bond) => bond.key === sole)!.id);
  const blocked = connectedRoute(a, b, measured(cut));
  const coatingPath = connectedRoute(coatingStart, coatingEnd, measured(cut));
  if (
    path.length?.value !== 10 ||
    alternate.length?.value !== 10 ||
    blocked.length ||
    coatingPath.length?.value !== 6 ||
    beginFront(blocked, time(0), speed(100)).due(step)
  )
    throw Error(
      "a shorter opening appeared through air or lost the coating route",
    );

  const fast = beginFront(path, time(0), speed(100));
  const slow = beginFront(path, time(0), speed(50));
  const cured = beginFront(coatingPath, time(0), speed(40));
  if (
    fast.due(step)?.value !== 10 ||
    slow.due(step)?.value !== 20 ||
    cured.due(step)?.value !== 15
  )
    throw Error("front deadlines did not follow the bridge distances");
  const world = createTimedWorld(Symbol("coating inspection"), step);
  result(world.time.setRate(playback));
  const [front, peer] = result(
    world.edit(
      (d) =>
        [
          d.emitAt(fast.due(step)!, "U arrival", "arrived"),
          d.emitAt(cured.due(step)!, "Independent coating", "cured"),
        ] as const,
    ),
  );
  const scheduled = () =>
    result(world.inspect()).scheduled.find((entry) => entry.owner === peer);
  const previous = scheduled();
  result(world.time.advance(4));
  const at = time(world.time.tick.value * step.value);
  if (
    fast.retime(at, speed(100)) !== fast ||
    !result(world.inspect()).scheduled.some(
      (entry) => entry.owner === front && entry.tick.value === 10,
    )
  )
    throw Error("an equal rate replaced the live appointment");
  const retimed = fast.retime(at, speed(50));
  if (
    fast.progress(at).value !== 4 ||
    retimed.progress(at).value !== 4 ||
    retimed.due(step)?.value !== 16
  )
    throw Error("the edit discarded the first four millimetres");
  result(
    world.edit((d) => {
      d.withdraw(front);
      d.emitAt(retimed.due(step)!, "U arrival", "arrived");
    }),
  );
  if (
    scheduled()?.owner !== previous?.owner ||
    scheduled()?.tick.value !== 15 ||
    result(world.inspect()).work.length !== 0
  )
    throw Error("the independent coating adopted the edited deadline");
  const peerResult = world.time.elapse(world.time.wake!.delay);
  result(peerResult);
  const frontResult = world.time.elapse(world.time.wake!.delay);
  result(frontResult);
  const observed = [...peerResult.occurrences, ...frontResult.occurrences]
    .map(({ tick, payload }) => `${tick.value} ${String(payload)}`)
    .join(",");
  if (
    observed !== "15 cured,16 arrived" ||
    world.time.wake ||
    peerResult.transfers.length ||
    frontResult.transfers.length
  )
    throw Error("coating did not settle after its actual scheduled arrivals");
  result(world.dispose());
}
inspectCoating(false, 1);
inspectCoating(true, 0.045);

const tinyStart = regionId();
const tinyEnd = regionId();
const short = connectedRoute(tinyStart, tinyEnd, [
  { a: tinyStart, b: tinyEnd, length: mm(3) },
]);
const fractional = beginFront(short, time(0), speed(5000));
if (
  fractional.due(time(0.3))?.value !== 2 ||
  fractional.progress(time(0.6)).value !== 3
)
  throw Error("front did not share the simulation clock's decimal grid");
const fractionalEdit = fractional.retime(time(0.3), speed(2500));
if (
  fractionalEdit.progress(time(0.3)).value !== 1.5 ||
  fractionalEdit.due(time(0.3))?.value !== 3 ||
  fractionalEdit.retime(time(0.9), speed(5000)) !== fractionalEdit
)
  throw Error("a rate edit lost prior distance or moved a completed arrival");

// The route display rounds both distances to 2^53. One more exact
// millimetre still moves the deadline past 8000 ms.
const midpoint = regionId();
const longBridges = [
  { a: tinyStart, b: midpoint, length: mm(2 ** 53) },
  { a: midpoint, b: tinyEnd, length: mm(1) },
];
const long = connectedRoute(tinyStart, tinyEnd, longBridges);
const shortcut = connectedRoute(tinyStart, tinyEnd, [
  ...longBridges,
  { a: tinyStart, b: tinyEnd, length: mm(2 ** 53) },
]);
if (
  long.length?.value !== shortcut.length?.value ||
  beginFront(long, time(0), speed(2 ** 50)).due(time(1))?.value !== 8001 ||
  beginFront(shortcut, time(0), speed(2 ** 50)).due(time(1))?.value !== 8000
)
  throw Error("the displayed route length decided the opening tick");

const clock = createTimedWorld(Symbol("accepted clock boundary"), time(0.3));
const measured = connectedRoute(tinyStart, tinyEnd, [
  { a: tinyStart, b: tinyEnd, length: mm(1.5) },
]);
const pending = beginFront(measured, clock.time, speed(1000));
result(clock.time.elapse({ unit: "host ms", value: 0.9 }));
const atBoundary = { tick: clock.time.tick, step: clock.time.step };
const shifted = pending.retime(atBoundary, speed(500));
const due = shifted.due(clock.time.step);
if (
  atBoundary.tick.value !== 3 ||
  shifted.progress(atBoundary).value !== 0.9 ||
  due?.value !== 7
)
  throw Error("the exact accepted clock boundary moved the arrival");
result(
  clock.edit((d) => {
    d.emitAt(due, "Adjusted coating", "ready");
  }),
);
const arrived = clock.time.advance(4);
result(arrived);
if (
  arrived.occurrences.length !== 1 ||
  arrived.occurrences[0]?.tick.value !== 7
)
  throw Error("the actual coating appointment missed tick 7");
result(clock.dispose());
