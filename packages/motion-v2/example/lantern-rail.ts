import {
  closedPolyline,
  polyline,
  type PathKnot,
  type Quantity,
} from "@promptctl/candymotion";

const frame = Symbol("inlay");
const seam = Symbol("seam");
const bottom = Symbol("right corner");
const high = Symbol("right shoulder");
const west = Symbol("left shoulder");
const low = Symbol("left corner");
const metres = (value: number): Quantity<"m"> => ({ unit: "m", value });
const at = <const I extends symbol>(
  id: I,
  x: number,
  y: number,
): PathKnot<typeof frame, I> => ({
  id,
  at: { frame, x, y },
});
const knots = [
  at(seam, 2, 0),
  at(bottom, 4, 0),
  at(high, 4, 3),
  at(west, 0, 3),
  at(low, 0, 0),
] as const;
const rail = closedPolyline(frame, knots);
const closure = Symbol("explicit closure");
const supplied = [
  ...knots,
  at(closure, 2, 0),
  at(Symbol("duplicate closing row"), 2, 0),
] as const;
const doubledSeam = closedPolyline(frame, supplied);
const openAfterReturn = polyline(frame, supplied);
if (openAfterReturn.sample(openAfterReturn.length).span.to !== closure)
  throw Error("an open route silently reassigned its named terminal knot");

if (rail.length.value !== 14 || doubledSeam.length.value !== 14)
  throw Error("the chosen rectangle must give a 14 m lap");
for (const [distance, x, y, dx, dy, leftX, leftY, from, to] of [
  [13.75, 1.75, 0, 1, 0, 0, 1, low, seam],
  [14.25, 2.25, 0, 1, 0, 0, 1, seam, bottom],
  [-0.25, 1.75, 0, 1, 0, 0, 1, low, seam],
  [14, 2, 0, 1, 0, 0, 1, seam, bottom],
  [-0, 2, 0, 1, 0, 0, 1, seam, bottom],
  [-Number.MIN_VALUE, 2, 0, 1, 0, 0, 1, low, seam],
  [Number.MAX_VALUE, 0, 0, 1, 0, 0, 1, low, seam],
  [-Number.MAX_VALUE, 4, 0, 0, 1, -1, 0, bottom, high],
  [-2 - 2 ** -51, 0, 2 ** -51, 0, -1, 1, 0, west, low],
  [-2, 0, 0, 1, 0, 0, 1, low, seam],
  [-2 + 2 ** -52, 2 ** -52, 0, 1, 0, 0, 1, low, seam],
] as const)
  for (const loop of [rail, doubledSeam]) {
    const sample = loop.sample(metres(distance));
    if (
      sample.at.x !== x ||
      sample.at.y !== y ||
      sample.tangent[0] !== dx ||
      sample.tangent[1] !== dy ||
      sample.left[0] !== leftX ||
      sample.left[1] !== leftY ||
      sample.span.from !== from ||
      sample.span.to !== to
    )
      throw Error(`wrong frame or span at station ${distance} m`);
  }

const [first, ...rest] = knots;
const reverse = closedPolyline(frame, [first, ...rest.reverse()]);
const reversed = reverse.sample(metres(-0.25));
if (
  reversed.at.x !== 2.25 ||
  reversed.at.y ||
  reversed.tangent[0] !== -1 ||
  reversed.left[1] !== -1 ||
  reversed.span.from !== bottom ||
  reversed.span.to !== seam
)
  throw Error("reversal changed the seam or kept its previous facing");

const width = 2 ** 53;
const wide = closedPolyline(frame, [
  at(seam, 0, 0),
  at(bottom, width, 0),
  at(high, width, 3),
  at(west, 0, 3),
]);
const edge = wide.sample(metres(-4.5));
if (
  wide.length.value !== 2 ** 54 + 8 ||
  edge.span.from !== high ||
  edge.span.to !== west ||
  edge.tangent[0] !== -1 ||
  edge.at.x !== 0 ||
  edge.at.y !== 3
)
  throw Error("the selected side of a rounded join was lost");

// When the last join rounds down, the exact phase can lie on the
// outgoing side of that station but before the measured start.
const higher = closedPolyline(frame, [
  at(seam, 0, 0),
  at(bottom, width, 0),
  at(high, width, 5),
  at(west, 0, 5),
]);
const departure = higher.sample(metres(-3.5));
if (
  higher.length.value !== 2 ** 54 + 8 ||
  departure.span.from !== west ||
  departure.span.to !== seam ||
  departure.tangent[1] !== -1 ||
  departure.at.x !== 0 ||
  departure.at.y !== 5
)
  throw Error("a rounded-down station extrapolated outside its selected span");
