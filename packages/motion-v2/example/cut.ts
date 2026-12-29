import {
  Region,
  area,
  cut,
  measure,
  locate,
  type Point,
} from "@promptctl/candymotion";

const frame = Symbol("material");
const p = (x: number, y: number): Point<typeof frame> => ({ x, y, frame });
const square = (a: number, b: number) => [p(a, a), p(b, a), p(b, b), p(a, b)];
const ring = new Region(frame, [square(0, 4), square(1, 3)]);
function split(
  r: typeof ring,
  a: Point<typeof frame>,
  b: Point<typeof frame>,
  ...expected: number[]
) {
  for (const parts of [cut(r, a, b), cut(r, b, a)]) {
    const sizes = parts.map((part) => area(part.region)).sort((x, y) => x - y);
    if (sizes.join() !== expected.join())
      throw Error("unexpected areas " + sizes.join());
  }
}
for (const x of [1, 2]) {
  const pieces = cut(ring, p(x, -1), p(x, 0));
  if (pieces.length !== 2) throw Error("expected two sides");
  for (const { region, newEdges } of pieces) {
    const { area: size, centroid } = measure(region);
    const left = centroid.x < x;
    const [want, cx] =
      x === 2 ? [6, left ? 5 / 6 : 19 / 6] : left ? [4, 0.5] : [8, 2.75];
    if (
      size !== want ||
      centroid.x !== cx ||
      centroid.y !== 2 ||
      locate(region, p(2, 2)) !== "exterior"
    )
      throw Error("lost opening");
    const cuts = newEdges
      .map(({ start, end }) => {
        if (start.x !== x || end.x !== x) throw Error("cut off line");
        return [Math.min(start.y, end.y), Math.max(start.y, end.y)].join("-");
      })
      .sort();
    if (cuts.join() !== "0-1,3-4")
      throw Error("cut through air or existing wall");
  }
}
const tile = new Region(frame, [square(0, 2)]);
split(tile, p(0, 0), p(2, 2), 2, 2);
split(tile, p(0, 0), p(2, 1), 1, 3);
for (const x of [-1, 0, 2]) {
  const parts = cut(tile, p(x, 1), p(x, 2));
  if (
    parts.length !== 1 ||
    parts[0]?.region !== tile ||
    parts[0].newEdges.length
  )
    throw Error("cut without material");
}
const fork = new Region(frame, [
  [
    p(-3, -3),
    p(3, -3),
    p(3, 3),
    p(1, 3),
    p(1, -1),
    p(-1, -1),
    p(-1, 3),
    p(-3, 3),
  ],
]);
split(fork, p(1, 0), p(0, 0), 6, 6, 16);
split(fork, p(1, -1), p(0, -1), 8, 8, 12);
split(ring, p(0.5, 0), p(0.5, 3), 2, 10);
function refuses(action: () => unknown, reason?: string) {
  try {
    action();
  } catch (e) {
    if (e instanceof RangeError && (!reason || e.message.includes(reason)))
      return;
    throw e;
  }
  throw Error("expected unsupported cut");
}
refuses(() => cut(ring, p(0, 0), p(0, 0)));
refuses(() => cut(ring, p(0, 2), p(2, 0)), "cut result");
const diamond = new Region(frame, [
  square(0, 5),
  [p(1, 2), p(2, 1), p(3, 2), p(2, 3)],
]);
refuses(() => cut(diamond, p(0, 1), p(1, 1)), "cut result");
split(tile, p(-1, -1), p(2, 1), 0.75, 3.25);
if (area(ring) !== 12) throw Error("refusal changed material");
const foreign = Symbol("material");
// @ts-expect-error One point of the cut uses another representation.
refuses(() => cut(ring, p(0, 0), { frame: foreign, x: 2, y: 1 }));

const through = cut(tile, p(0, 0), p(3, 2));
if (
  through.length !== 2 ||
  through.some(
    (part) =>
      !part.newEdges.some(({ start, end }) =>
        [start, end].some((v) => v.x === 2 && v.y === 4 / 3),
      ),
  )
)
  throw Error("rounded crossing");
