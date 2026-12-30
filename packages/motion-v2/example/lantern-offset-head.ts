import {
  closedPolyline,
  materialFrame,
  type ClosedPathSample,
  type Point,
} from "@promptctl/candymotion";

// The inspection head receives only the positioned frame and its own
// offset policy. It does not read mark prototypes or display state.
function mark<F extends symbol>(
  sample: Pick<ClosedPathSample<F>, "at" | "left">,
  metresPerUnit: number,
  offset: number,
): Point<F> {
  const placement = materialFrame(sample.at, metresPerUnit);
  const [x, y] = sample.left;
  return placement.material(placement.local(x * offset, y * offset));
}

const frame = Symbol("rotated rail");
const seam = Symbol("same seam");
const east = Symbol("east end");
const northEast = Symbol("north east");
const northWest = Symbol("north west");
const west = Symbol("west end");
const route = [seam, east, northEast, northWest, west] as const;
const written = [
  [seam, 2, 0],
  [east, 4, 0],
  [northEast, 4, 3],
  [northWest, 0, 3],
  [west, 0, 0],
] as const;

for (const offset of [0, 2 ** 56])
  for (const reverseRows of [false, true]) {
    const placement = materialFrame({ frame, x: offset, y: -offset }, 0.5);
    const rows = new Map(
      (reverseRows ? [...written].reverse() : written).map(([id, x, y]) => [
        id,
        placement.material(placement.local(-y, x)),
      ]),
    );
    const track = closedPolyline(
      frame,
      route.map((id) => ({ id, at: rows.get(id)! })),
      0.5,
    );
    for (const [distance, expected, from, to] of [
      [14.25, 2.25, seam, east],
      [-0.25, 1.75, west, seam],
      [13.75, 1.75, west, seam],
    ] as const) {
      const sample = track.sample({ unit: "m", value: distance });
      const shifted = mark(sample, 0.5, 0.2);
      const carried = placement.metres(shifted);
      if (
        sample.span.from !== from ||
        sample.span.to !== to ||
        sample.tangent[0] !== 0 ||
        sample.tangent[1] !== 1 ||
        sample.left[0] !== -1 ||
        sample.left[1] !== 0 ||
        carried.x !== -0.2 ||
        carried.y !== expected
      )
        throw Error("a rotated inspection head changed sides around its seam");
      if (offset && shifted.x !== sample.at.x)
        throw Error("the two offset placements should share a displayed x");
    }
  }
