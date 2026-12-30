import {
  Region,
  accepted,
  createTimedWorld,
  sameRegion,
  materialFrame,
  signedDistance,
  type Point,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const glass = Symbol("stained glass");
const at = (x: number, y: number): Point<typeof glass> => ({
  frame: glass,
  x,
  y,
});
const outlines = [
  [at(0, 0), at(4, 0), at(4, 4), at(0, 4)],
  [at(1, 1), at(3, 1), at(3, 3), at(1, 3)],
];

function same(actual: number, expected: number) {
  if (!Object.is(actual, expected))
    throw Error(`expected distance ${expected}, got ${actual}`);
}
function refused(read: () => unknown, message: string) {
  try {
    read();
  } catch (error) {
    if (error instanceof RangeError && error.message === message) return;
    throw error;
  }
  throw Error("accepted an invalid rim query");
}

for (const offset of [0, 2 ** 56]) {
  const placement = materialFrame(at(offset, offset), 1);
  const placed = ({ x, y }: Point<typeof glass>) =>
    placement.material(placement.local(x, y));
  for (const reverse of [false, true]) {
    const rows = outlines.map((loop) => loop.map(placed));
    if (reverse) for (const loop of rows.reverse()) loop.reverse();
    const pane = new Region(glass, rows);
    for (const [x, y, expected] of [
      [0.75, 2, -0.25],
      [1.25, 2, 0.25],
      [4.25, 2, 0.25],
      [1, 2, 0],
    ] as const)
      same(signedDistance(pane, placed(at(x, y))), expected);

    const triangle = new Region(glass, [
      [at(0, 0), at(4, 0), at(0, 2)].map(placed),
    ]);
    same(signedDistance(triangle, placed(at(3, 2))), Math.sqrt(1.8));
    const solid = new Region(glass, [outlines[0]!.map(placed)]);
    same(signedDistance(solid, placed(at(1.25, 2))), -1.25);
  }
}

for (const scale of [2 ** -600, 2 ** 600]) {
  const scalePoint = ({ x, y }: Point<typeof glass>) =>
    at(x * scale, y * scale);
  const scaled = new Region(
    glass,
    outlines.map((loop) => loop.map(scalePoint)),
  );
  same(signedDistance(scaled, scalePoint(at(1.25, 2))), 0.25 * scale);
}

const pane = new Region(glass, outlines);
const probe = {
  ...at(0.75, 2),
  get paint(): never {
    throw Error("a distance does not read paint");
  },
};
same(signedDistance(pane, probe), -0.25);
const other = Symbol("screen");
const foreign: Point<typeof other> = {
  frame: other,
  get x(): never {
    throw Error("read an incompatible frame");
  },
  y: 2,
};
refused(
  () => signedDistance<symbol>(pane, foreign),
  "point belongs to another representation",
);
function wrongFrame() {
  // @ts-expect-error The screen point needs to be projected into the glass.
  return signedDistance(pane, foreign);
}
void wrongFrame;

for (const sleepers of [0, 32, 64]) {
  const world = createTimedWorld(Symbol("clearance gauge"), {
    unit: "simulation ms",
    value: 10,
  });
  const shape = result(
    world.install({ id: Symbol(), initial: pane }, (v) => v),
  );
  const gauge = result(world.install({ id: Symbol(), initial: 0 }));
  for (let i = 0; i < sleepers; i++)
    result(world.install({ id: Symbol(), initial: pane }, (v) => v));
  let evaluations = 0;
  result(
    world.edit((d) => {
      d.derive(
        gauge,
        (region: Region<typeof glass>) => {
          evaluations++;
          return signedDistance(region, probe);
        },
        ["rim"],
        { rim: accepted(shape, (v) => v, sameRegion) },
        (v) => v,
      );
    }),
  );
  const tick = world.time.advance(1);
  result(tick);
  same(result(world.read(gauge)), -0.25);
  if (tick.transfers.length || world.time.wake || evaluations !== 1)
    throw Error("gauge did recurrent physical work");

  const reversed = new Region(
    glass,
    outlines
      .slice()
      .reverse()
      .map((loop) => loop.slice().reverse()),
  );
  result(world.set(shape, reversed));
  result(world.time.advance(360_000));
  if (world.time.wake || evaluations !== 1)
    throw Error("equivalent contours requested work in a sleeping world");

  const opening = result(
    world.connect(
      [
        {
          role: "pane",
          accepts: (v: Region<typeof glass>) => v.contours.length > 1,
        },
      ],
      { pane: shape },
    ),
  );
  const stamp = world.revision;
  const solid = new Region(glass, [outlines[0]!]);
  if (
    world.set(shape, solid).accepted ||
    world.revision !== stamp ||
    result(world.read(shape)) !== reversed ||
    world.time.wake
  )
    throw Error("a refused shape changed the accepted gauge input");
  same(result(world.read(gauge)), -0.25);
  result(world.withdraw(opening));
  result(world.set(shape, solid));
  result(world.time.advance(1));
  same(result(world.read(gauge)), -0.75);
  if (Number(evaluations) !== 2 || world.time.wake)
    throw Error("the changed pane did not update exactly one reading");
  result(world.dispose());
}

// Intermediate offsets can exceed binary64 even when the selected
// coordinate is exactly representable in both directions.
const max = Number.MAX_VALUE;
const scaledFrame = materialFrame(at(-max, 0), 0.5);
same(scaledFrame.metres(at(max, 0)).x, max);
same(scaledFrame.material(scaledFrame.local(max, 0)).x, max);
