import {
  area,
  materialSpans,
  plateFrame,
  Region,
  tessellate,
  worldPoint,
  type Point,
  type Triangle,
} from "@promptctl/candymotion";
import { at, sheet } from "./plate.js";

type P = Point<typeof sheet>;
const box = (x: number, y: number, w: number, h: number) => [
  at(x, y),
  at(x + w, y),
  at(x + w, y + h),
  at(x, y + h),
];
// The opening leaves a 1/8-unit bridge. The separate fleck has a 1/16-unit side.
export function stencil(width: number, flecks: number) {
  return new Region(sheet, [
    box(0, 0, 4, 3),
    box(1, 0.125, width, 2),
    ...Array.from({ length: flecks }, (_, i) => box(5 + i, 1, 1 / 16, 1 / 16)),
  ]);
}
export const stock = stencil(2, 1);
const packed = stock.contours.map(
  (loop) => new Float64Array(loop.flatMap(({ x, y }) => [x, y])),
);
const restored = new Region(
  sheet,
  packed
    .reverse()
    .map((values) =>
      Array.from({ length: values.length / 2 }, (_, i) =>
        at(values[2 * i]!, values[2 * i + 1]!),
      ).reverse(),
    ),
);

function cross(a: P, b: P, c: P) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
function covers(mesh: ReadonlyArray<Triangle<typeof sheet>>, p: P) {
  return mesh.some(
    ({ corners: [a, b, c] }) =>
      cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0,
  );
}
const id = Symbol("pin carrier");
const pose = { id, x: 9, y: 7, angle: Math.PI / 2 };
function pin(region: typeof stock) {
  return worldPoint(pose, plateFrame(region, 2).on(id, at(2, 1 / 16)));
}
const fixed = pin(stock);
const edgeKey = (a: P, b: P) => [a.x, a.y, b.x, b.y].join(",");
for (const region of [stock, restored]) {
  let last = 0;
  for (const spacing of [4, 1, 0.5]) {
    const mesh = [...tessellate(region, spacing)].reverse();
    if (mesh.length <= last) throw Error("no refinement");
    last = mesh.length;
    const interior = new Set<string>();
    const lengths = new Map<string, number>();
    let total = 0;
    for (const { corners, walls } of mesh) {
      const twice = cross(...corners);
      if (!(twice > 0)) throw Error("winding");
      total += twice / 2;
      corners.forEach((a, i) => {
        const b = corners[(i + 1) % 3]!;
        const length = Math.hypot(a.x - b.x, a.y - b.y);
        if (length > spacing) throw Error("spacing");
        const wall = walls[i];
        if (wall) {
          const { start, end } = wall;
          if (
            cross(start, end, a) ||
            cross(start, end, b) ||
            (b.x - a.x) * (end.x - start.x) + (b.y - a.y) * (end.y - start.y) <=
              0
          )
            throw Error("directed boundary");
          const key = edgeKey(start, end);
          lengths.set(key, (lengths.get(key) ?? 0) + length);
        } else if (!interior.delete(edgeKey(b, a))) interior.add(edgeKey(a, b));
      });
    }
    for (const loop of region.contours)
      loop.forEach((a, i) => {
        const b = loop[(i + 1) % loop.length]!;
        if (lengths.get(edgeKey(a, b)) !== Math.hypot(b.x - a.x, b.y - a.y))
          throw Error("incomplete wall");
      });
    if (
      interior.size ||
      total !== area(region) ||
      covers(mesh, at(2, 1)) ||
      !covers(mesh, at(2, 1 / 16)) ||
      !covers(mesh, at(5 + 1 / 32, 1 + 1 / 32))
    )
      throw Error("coverage");
    const mark = pin(region);
    if (mark.x !== fixed.x || mark.y !== fixed.y) throw Error("pin moved");
  }
}

// A measuring tool has no renderer. Widening only the opening must
// change its reading even with many unrelated pieces in the stock.
for (const count of [1, 32, 64])
  for (const width of [1, 2]) {
    const region = stencil(width, count);
    const spans = materialSpans(region, at(-1, 1.5), at(4.5, 1.5));
    if (spans.length !== 2 || spans[1]!.start.x - spans[0]!.end.x !== width)
      throw Error("opening measurement");
    const mesh = tessellate(region, 1);
    if (covers(mesh, at(2.5, 1.5)) !== (width === 1))
      throw Error("changed opening");
    for (let i = 0; i < count; i++)
      if (!covers(mesh, at(5 + i + 1 / 32, 1 + 1 / 32)))
        throw Error("missing fleck");
  }
