import {
  accepted,
  createTimedWorld,
  firstExit,
  locate,
  Region,
  sameRegion,
} from "@promptctl/candymotion";
import { pane, shoulder } from "./glasswing-pane.js";
import { result } from "./result.js";

const frame = Symbol("glasswing");
const east = [1, 0] as const;
const diagonal = [1, -1] as const;
const up = [1, 2 ** -60] as const;
const down = [1, -(2 ** -60)] as const;
type Plate = Region<typeof frame>;
type Fixture = ReturnType<typeof pane<typeof frame>>;

function same(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error(
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}
function observation(
  p: Fixture,
  hit: ReturnType<typeof firstExit<typeof frame>>,
) {
  return (
    hit && [
      hit.distance,
      p.local(hit.point),
      hit.point.edges.map(({ start, end }) => [p.local(start), p.local(end)]),
    ]
  );
}
function point(p: Fixture, hit: ReturnType<typeof firstExit<typeof frame>>) {
  return hit && [hit.distance, p.local(hit.point)];
}
function reject(operation: () => unknown) {
  try {
    operation();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("accepted an invalid ray");
}

for (const offset of [0, 2 ** 56]) {
  let before: unknown;
  for (const reverse of [false, true]) {
    const p = pane(frame, { offset, reverse });
    const { shape: ring, at } = p;
    const toHole = firstExit(ring, at(0.25, 2), east, 0.75);
    same(point(p, toHole), [0.75, [1, 2]]);
    same(firstExit(ring, at(0.25, 2), east, 0.5), undefined);
    same(firstExit(ring, at(0.25, 2), east, 0.75 - 2 ** -53), undefined);
    same(point(p, firstExit(p.solid(), at(0.25, 2), east, 4)), [3.75, [4, 2]]);
    same(point(p, firstExit(ring, at(0.5, 1.5), diagonal, 4)), [
      Math.sqrt(4.5),
      [2, 0],
    ]);
    same(point(p, firstExit(ring, at(0.25, 1), east, 4)), [3.75, [4, 1]]);
    for (const strength of [Number.MIN_VALUE, 39, Number.MAX_VALUE])
      same(
        observation(p, firstExit(ring, at(0.25, 2), [strength, 0], 0.75)),
        observation(p, toHole),
      );

    const step = shoulder(frame, p.at, reverse);
    const from = at(0.5, 2);
    const exit = firstExit(step, from, east, 2.5);
    same(point(p, exit), [2.5, [3, 2]]);
    same(firstExit(step, from, east, 2.5 - 2 ** -51), undefined);
    same(exit?.point.edges.length, 2);
    const tilted = firstExit(step, from, up, 3);
    same([tilted?.distance, tilted && p.local(tilted.point)[0]], [2.5, 3]);
    same(firstExit(step, from, up, 2.5), undefined);
    same(firstExit(step, from, down, 0.5), undefined);
    const lower = firstExit(step, from, down, 3);
    same([lower?.distance, lower && p.local(lower.point)[0]], [0.5, 1]);
    const readings = [
      observation(p, toHole),
      observation(p, exit),
      observation(p, tilted),
      observation(p, lower),
    ];
    if (reverse) same(readings, before);
    else before = readings;
  }
}

for (const scale of [2 ** -600, 2 ** 600]) {
  const p = pane(frame, { scale });
  same(point(p, firstExit(p.shape, p.at(0.25, 2), east, 0.75 * scale)), [
    0.75 * scale,
    [1, 2],
  ]);
}

const p = pane(frame);
reject(() => firstExit(p.shape, p.at(1, 2), east, 8));
reject(() => firstExit(p.shape, p.at(2, 2), east, 8));
reject(() => firstExit(p.shape, p.at(-1, 2), east, 8));
for (const direction of [
  [0, 0],
  [NaN, 1],
  [1, Infinity],
] as const)
  reject(() => firstExit(p.shape, p.at(0.25, 2), direction, 8));
for (const reach of [0, -1, Infinity, NaN])
  reject(() => firstExit(p.shape, p.at(0.25, 2), east, reach));
const other = Symbol("other representation");
const foreign = {
  frame: other,
  get x(): never {
    throw Error("foreign point was read");
  },
  y: 2,
};
reject(() => firstExit<symbol>(p.shape, foreign, east, 8));
function badFrame() {
  // @ts-expect-error The launch point belongs in the pane's frame.
  return firstExit(p.shape, foreign, east, 8);
}
void badFrame;

for (const unrelated of [0, 32, 64]) {
  const world = createTimedWorld(Symbol("glass gauge"), {
    unit: "simulation ms",
    value: 10,
  });
  const stock = result(
    world.install({ id: Symbol(), initial: p.shape }, (value) => value),
  );
  const gauge = result(world.install({ id: Symbol(), initial: 0 }));
  let evaluations = 0;
  for (let i = 0; i < unrelated; i++)
    result(world.install({ id: Symbol(), initial: p.shape }, (value) => value));
  result(
    world.edit((d) => {
      d.derive(
        gauge,
        (shape: Plate) => {
          evaluations++;
          return firstExit(shape, p.at(0.25, 2), east, 8)!.distance;
        },
        ["material"],
        { material: accepted(stock, (value) => value, sameRegion) },
        (value) => value,
      );
    }),
  );
  const first = world.time.advance(1);
  result(first);
  same(
    [evaluations, result(world.read(gauge)), first.transfers.length],
    [1, 0.75, 0],
  );
  const reversed = pane(frame, { reverse: true }).shape;
  result(world.set(stock, reversed));
  result(world.time.advance(360_000));
  if (world.time.wake || evaluations !== 1)
    throw Error("storage order woke the ray");
  const stencil = result(
    world.connect(
      [
        {
          role: "glass",
          accepts: (shape: Plate) => locate(shape, p.at(2, 2)) === "void",
        },
      ],
      { glass: stock },
    ),
  );
  const old = firstExit(result(world.read(stock)), p.at(0.25, 2), east, 8);
  const revision = world.revision;
  const solid = p.solid();
  if (
    world.set(stock, solid).accepted ||
    world.revision !== revision ||
    result(world.read(stock)) !== reversed ||
    world.time.wake
  )
    throw Error("a refused pane replaced the current boundary");
  result(world.withdraw(stencil));
  result(world.set(stock, solid));
  const changed = world.time.advance(1);
  result(changed);
  same(
    [evaluations, result(world.read(gauge)), changed.transfers.length],
    [2, 3.75, 0],
  );
  if (world.time.wake) throw Error("the one-shot gauge kept running");
  result(world.dispose());
  same(point(p, old), [0.75, [1, 2]]);
}
