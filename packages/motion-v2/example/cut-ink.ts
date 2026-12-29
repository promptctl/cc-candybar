import {
  Region,
  cut,
  mapCut,
  measure,
  locate,
  type Face,
  type Attribute,
  type Point,
} from "@promptctl/candymotion";
import { at, front, mark, plate, sheet } from "./plate.js";
import { lettering } from "./ink.js";

const pieces = Symbol("placed");
const displayed = (x: number, y: number): Point<typeof pieces> => ({
  frame: pieces,
  x,
  y,
});
type FaceAt = Face<typeof pieces>;
const point = (face: FaceAt, x: number, y: number) => ({
  face,
  local: displayed(x, y),
});

for (const x of [2, 1]) {
  const parts = cut(plate, at(x, 0), at(x, 1));
  for (const order of [parts, parts.slice().reverse()]) {
    const mapping = mapCut(front, pieces, order, ({ region }) =>
      displayed(measure(region).centroid.x > x ? 10 : 0, 0),
    );
    const pin = mapping.survivors(mark(3.5, 2)),
      seam = mapping.survivors(mark(x, 0.5));
    if (
      pin.kind !== "unique" ||
      pin.value.local.x !== 13.5 ||
      pin.value.local.y !== 2 ||
      seam.kind !== "shared" ||
      seam.choices.length !== 2
    )
      throw Error("wrong survivors");
    const wall = mapping.survivors(mark(x, 2));
    if (wall.kind !== (x === 2 ? "missing" : "unique")) throw Error("old wall");
    if (wall.kind === "unique" && wall.value.local.x !== 1)
      throw Error("old wall moved");
    const original = mapping.sourceAt(pin.value);
    if (
      !original ||
      original === "new surface" ||
      original.face.id !== front.id ||
      original.local.x !== 3.5 ||
      original.local.y !== 2
    )
      throw Error("wrong material");
    const right = mapping.pieces.find(
      (piece) => piece.front.id === pin.value.face.id,
    )!;
    const bottom = right.walls.find(
      (edge) => Math.min(edge.start.y, edge.end.y) === 0,
    )!;
    const raw = point(bottom.face, 10 + x, 0.5);
    const shade = (edge: string) =>
      lettering<typeof sheet, typeof pieces, string>(
        mapping,
        (p) => p.local.x + "," + p.local.y,
        edge,
      );
    for (const color of ["ochre", "slate"]) {
      const ink = shade(color);
      if (
        ink(pin.value) !== "3.5,2" ||
        ink(raw) !== color ||
        ink(point(bottom.face, 10 + x, 2)) !== undefined ||
        ink(point(right.front, 10 + x, 0.5)) !== x + ",0.5"
      )
        throw Error("new wall inherited ink");
    }
    const replacement = Symbol("placed");
    const other = {
      face: { ...right.front, representation: replacement },
      local: { frame: replacement, x: 13.5, y: 2 },
    };
    let rejected = false;
    try {
      // @ts-expect-error Same key in another representation is a different face.
      mapping.sourceAt(other);
    } catch (e) {
      rejected = e instanceof RangeError;
    }
    if (!rejected) throw Error("foreign face");
  }
}

// The corner at the foot of the seam occurs on two independent faces.
const { pieces: halves } = mapCut(
  front,
  pieces,
  cut(plate, at(2, 0), at(2, 1)),
);
const corners = halves.map(({ front, part }) => {
  const loop = part.region.contours[0]!;
  const index = loop.findIndex((v) => v.x === 2 && v.y === 0);
  if (index < 0) throw Error("missing cut corner");
  return {
    representation: pieces,
    domain: "corner",
    face: front,
    index,
  } as const;
});
const a = corners[0]!,
  b = corners[1]!;
const rows = new Float64Array([0, 0, 1, 0, 0, 0]);
const positions = new Map([
  [a, 0],
  [b, 2],
]);
const uv: Attribute<typeof a, Point<"artwork">> = {
  representation: pieces,
  domain: "corner",
  read(c) {
    const i = positions.get(c);
    if (i === undefined) throw Error("retired corner");
    return { frame: "artwork", x: rows[i]!, y: rows[i + 1]! };
  },
};
const retained = uv.read(a);
if (retained.x !== 0 || uv.read(b).x !== 1) throw Error("shared coordinates");
rows.copyWithin(4, 0, 2);
positions.set(a, 4);
rows[0] = 99;
rows[4] = 0.5;
if (uv.read(a).x !== 0.5 || uv.read(b).x !== 1) throw Error("adjacent changed");
positions.clear();
rows.fill(NaN);
if (retained.x !== 0 || retained.y !== 0) throw Error("borrowed artwork");
function invalid(face: FaceAt) {
  // @ts-expect-error A face alone cannot supply corner data.
  uv.read(face);
}
void invalid;

// The exact corner on a sloping source edge survives both translations.
const tri = new Region(sheet, [[at(0, 0), at(3, 1), at(0, 1)]]);
const halvesOfTri = cut(tri, at(1, 0), at(1, 1));
const transfer = mapCut(front, pieces, halvesOfTri, () => displayed(10, 4));
const edge = halvesOfTri[0]!.newEdges[0]!;
const tip = edge.start.y < edge.end.y ? edge.start : edge.end;
const matches = transfer.survivors({ face: front, local: tip });
if (matches.kind !== "shared") throw Error("rounded seam");
for (const match of matches.choices) {
  const from = transfer.sourceAt(match);
  if (!from || from === "new surface" || locate(tri, from.local) !== "boundary")
    throw Error("lost corner");
}
