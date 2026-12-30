import {
  materialFrame,
  polyline,
  type Polyline,
  type Quantity,
} from "@promptctl/candymotion";

// The label uses only the bearing and authored span from the inspection
// point. The storage order, clock, other marks and simulation are absent.
function inspection<F extends symbol>(
  path: Pick<Polyline<F>, "sample">,
  distance: Quantity<"m">,
) {
  const selected = path.sample(distance);
  return {
    at: selected.at,
    from: selected.span.from,
    to: selected.span.to,
    bearing: selected.tangent,
  };
}

const frame = Symbol("inspection material");
const A = Symbol("outbound start");
const B = Symbol("far end");
const C = Symbol("return end");
const D = Symbol("side exit");
const declaredRoute = [A, B, C, D] as const;
type Knot = (typeof declaredRoute)[number];
const authored = [
  [A, 0, 0],
  [B, 1, 0],
  [C, 0, 0],
  [D, 0, 1],
] as const;
const metres = (value: number): Quantity<"m"> => ({ unit: "m", value });

for (const reversedStorage of [false, true]) {
  const rows = new Map<Knot, readonly [number, number]>();
  for (const [id, x, y] of reversedStorage ? [...authored].reverse() : authored)
    rows.set(id, [x, y]);
  for (const offset of [0, 2 ** 56]) {
    const placement = materialFrame({ frame, x: offset, y: -offset }, 0.5);
    const knots = declaredRoute.map((id) => {
      const [x, y] = rows.get(id)!;
      return {
        id,
        at: placement.material(placement.local(x, y)),
        get unusedInk(): never {
          throw Error("the route consulted the label's paint");
        },
      };
    });
    const path = polyline(frame, knots, 0.5);
    knots.reverse();
    for (const [s, x, y, dx, dy, from, to] of [
      [1.5, 0.5, 0, -1, 0, B, C],
      [0.5, 0.5, 0, 1, 0, A, B],
      [1.5, 0.5, 0, -1, 0, B, C],
      [2, 0, 0, 0, 1, C, D],
      [0, 0, 0, 1, 0, A, B],
    ] as const) {
      const label = inspection(path, metres(s));
      const point = placement.metres(label.at);
      if (
        label.from !== from ||
        label.to !== to ||
        label.bearing[0] !== dx ||
        label.bearing[1] !== dy ||
        point.x !== x ||
        point.y !== y
      )
        throw Error(
          "the inspection label lost its authored direction or place",
        );
      if (offset && label.at.x !== offset)
        throw Error("the translated case should share its rounded coordinates");
    }
  }
}
