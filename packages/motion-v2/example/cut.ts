import {
  boundaryNormal,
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

// A reflex point on the line separates two tips. Rotating the line through
// that point changes the connected components without creating a sliver.
const tips = new Region(frame, [[p(0, 0), p(4, 0), p(4, 4), p(2, 2), p(0, 4)]]);
split(tips, p(0, 2), p(1, 2), 2, 2, 8);
const nested = new Region(frame, [
  square(0, 10),
  square(1, 9),
  square(2, 8),
  square(3, 7),
]);
split(nested, p(0.5, 0), p(0.5, 1), 5, 20, 31);
split(nested, p(5, 0), p(5, 1), 10, 10, 18, 18);

const unit = new Region(frame, [square(0, 1)]);
const oblique = cut(unit, p(0, 0), p(3, 1));
for (const { region } of oblique) {
  if (
    locate(region, p(3 / 8, 1 / 8)) !== "boundary" ||
    cut(region, p(3, 1), p(0, 0))[0]?.region !== region
  )
    throw Error("rounded away exact seam");
}
for (const y of [1 / 8 - 2 ** -56, 1 / 8 + 2 ** -55]) {
  if (
    oblique
      .map((part) => locate(part.region, p(3 / 8, y)))
      .sort()
      .join() !== "exterior,material"
  )
    throw Error("merged distinct sides");
}
const wedge = new Region(frame, [[p(0, 0), p(3, 1), p(0, 1)]]);
for (const part of cut(wedge, p(1, 0), p(1, 1))) {
  for (const edge of part.newEdges)
    for (const tip of [edge.start, edge.end])
      if (locate(wedge, tip) !== "boundary")
        throw Error("lost source boundary");
}

const upper = oblique.find(
  (part) => locate(part.region, p(0.5, 0.75)) === "material",
)!;
const copied = new Region(
  frame,
  upper.region.contours.map((loop) => loop.map((v) => ({ ...v }))),
);
if (locate(copied, p(3 / 8, 1 / 8)) !== "boundary")
  throw Error("copied crossing");

for (const x of [0, 2 ** 52]) {
  const panel = new Region(frame, [
    [p(x - 1, 1), p(x + 4, 1), p(x + 4, 3), p(x - 1, 3)],
  ]);
  const parts = cut(panel, p(x, 0), p(x + 1, 2));
  if (parts.length !== 2) throw Error("missing diagonal");
  for (const { region } of parts) {
    const n = boundaryNormal(region, p(x + 1, 2));
    const s = area(region) === 4 ? 1 : -1;
    if (
      n.kind !== "unique" ||
      n.value.x !== (s * 2) / Math.sqrt(5) ||
      n.value.y !== -s / Math.sqrt(5)
    )
      throw Error("rounded normal");
  }
}
const sliver = cut(
  new Region(frame, [square(1, 2)]),
  p(1, 0),
  p(1 + Number.EPSILON, 4),
);
const thin = sliver.find((part) => area(part.region) < 0.5);
if (!thin || area(thin.region) !== (3 * Number.EPSILON) / 8)
  throw Error("lost thin material");
const seam = thin.newEdges[0]!;
if (cut(thin.region, seam.start, seam.end)[0]?.region !== thin.region)
  throw Error("repeated thin cut");
const base = thin.region.contours[0]!.filter((v) => v.y === 1);
if (cut(thin.region, base[0]!, base[1]!)[0]?.region !== thin.region)
  throw Error("distinct vertices");
