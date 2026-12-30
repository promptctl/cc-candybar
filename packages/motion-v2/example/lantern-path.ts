import { polyline, type PathKnot, type Quantity } from "@promptctl/candymotion";

const frame = Symbol("gauge plate");
const entry = Symbol("entry");
const corner = Symbol("turn");
const exit = Symbol("outlet");
const duplicate = Symbol("co-located row");
const metres = (value: number): Quantity<"m"> => ({ unit: "m", value });
const knot = (id: symbol, x: number, y: number): PathKnot<typeof frame> => ({
  id,
  at: { frame, x, y },
});
const start = knot(entry, 0, 0);
const join = knot(corner, 2, 0);
const end = knot(exit, 2, 1);
const path = polyline(frame, [start, join, knot(duplicate, 2, 0), end]);

if (path.length.unit !== "m" || path.length.value !== 3)
  throw Error("expected a 3 m rail");
for (const [s, x, y, dx, dy, from, to] of [
  [0, 0, 0, 1, 0, entry, corner],
  [0.5, 0.5, 0, 1, 0, entry, corner],
  [1.5, 1.5, 0, 1, 0, entry, corner],
  [2 - Number.EPSILON, 2 - Number.EPSILON, 0, 1, 0, entry, corner],
  [2, 2, 0, 0, 1, corner, exit],
  [2.5, 2, 0.5, 0, 1, corner, exit],
  [3, 2, 1, 0, 1, corner, exit],
] as const) {
  const sample = path.sample(metres(s));
  if (
    x !== sample.at.x ||
    y !== sample.at.y ||
    dx !== sample.tangent[0] ||
    dy !== sample.tangent[1] ||
    sample.span.from !== from ||
    sample.span.to !== to
  )
    throw Error(`incorrect travelled position, bearing or span at ${s} m`);
}

function refuses(operation: () => unknown, diagnosis: RegExp) {
  try {
    operation();
  } catch (error) {
    if (error instanceof Error && diagnosis.test(error.message)) return;
    throw error;
  }
  throw Error("expected the invalid path or distance to refuse");
}
for (const bad of [-Number.MIN_VALUE, 3 + 2 * Number.EPSILON])
  refuses(() => path.sample(metres(bad)), /outside/);
for (const bad of [NaN, Infinity])
  refuses(() => path.sample(metres(bad)), /finite value/);
refuses(
  // @ts-expect-error A duration does not measure a station.
  () => path.sample({ unit: "host ms", value: 1 }),
  /expected a finite value/,
);
refuses(() => polyline(frame, [start, knot(corner, 0, 0)]), /nonempty/);
refuses(() => polyline(frame, [start, join, start]), /distinct/);
refuses(() => {
  // @ts-expect-error An explicit null is not an authored numeric scale.
  polyline(frame, [start, end], null);
}, /positive metres per unit/);

const sparse: PathKnot<typeof frame>[] = [start];
sparse[2] = end;
refuses(() => polyline(frame, sparse), /ordered path knot/);
const foreign: unique symbol = Symbol("other plate");
refuses(
  () =>
    polyline(frame, [
      start,
      {
        id: exit,
        at: {
          // @ts-expect-error A foreign frame requires explicit placement.
          frame: foreign,
          get x(): number {
            throw Error("the alien coordinate getter ran");
          },
          y: 1,
        },
      },
    ]),
  /another representation/,
);

const long = 2 ** 53;
const short = knot(exit, long, 3);
const angled = polyline(frame, [start, knot(corner, long, 0), short]);
if (
  angled.length.value !== long + 4 ||
  angled.sample(metres(long + 2)).at.y !== 2 ||
  angled.sample(angled.length).at.y !== 3
)
  throw Error("the rounded final station stretched a measured span");
const extended = polyline(frame, [
  start,
  knot(corner, long, 0),
  short,
  knot(duplicate, long, 8),
]);
if (extended.sample(metres(long + 6)).at.y !== 6)
  throw Error("the rounded join changed the elapsed distance of the next span");
refuses(
  () => polyline(frame, [start, knot(corner, long, 0), knot(exit, long, 1)]),
  /path station/,
);

const extreme = polyline(
  frame,
  [knot(entry, -Number.MAX_VALUE, 0), knot(exit, Number.MAX_VALUE, 0)],
  0.25,
);
if (
  extreme.length.value !== Number.MAX_VALUE / 2 ||
  extreme.sample(metres(Number.MAX_VALUE / 4)).at.x !== 0
)
  throw Error("a finite scaled length overflowed in world coordinates");
const tiny = polyline(frame, [start, knot(exit, Number.MAX_VALUE, 0)]);
if (tiny.sample(metres(Number.MIN_VALUE)).at.x !== Number.MIN_VALUE)
  throw Error(
    "the representable displacement was lost by rounding the fraction",
  );

const worldKnot = { frame: "world" as const, x: 2, y: 0 };
const worldKnots = [
  { id: entry, at: { frame: "world", x: 0, y: 0 } },
  { id: exit, at: worldKnot },
] as const;
const measuredWorld = polyline("world", worldKnots);
refuses(() => {
  // @ts-expect-error World coordinates already express physical metres.
  polyline("world", worldKnots, 0.5);
}, /world coordinates already use metres/);
worldKnot.x = 5;
const worldPoint = measuredWorld.sample(metres(1)).at;
if (
  worldPoint.frame !== "world" ||
  worldPoint.x !== 1 ||
  measuredWorld.sample(measuredWorld.length).at.x !== 2
)
  throw Error("world point capture changed after a later edit to the source");
