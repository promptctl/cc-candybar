import {
  Region,
  cut,
  mapCut,
  captureSurfacePoint,
  sameSurfacePoint,
  measure,
  centroid,
  locate,
  type CutPart,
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

// A provider may move the same row to the next part and overwrite its edges.
function* packed(parts: ReadonlyArray<CutPart<typeof sheet>>) {
  const cursor = { ...parts[0]! };
  for (const part of parts) yield Object.assign(cursor, part);
}
for (const x of [2, 1]) {
  const parts = cut(plate, at(x, 0), at(x, 1));
  for (const order of [parts, parts.slice().reverse()]) {
    const mapping = mapCut(front, pieces, packed(order), (region) =>
      displayed(centroid(region).x > x ? 10 : 0, 0),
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
    const right = mapping.pieceFor(pin.value.face)!;
    for (const piece of mapping.pieces) {
      const left = piece !== right;
      if (
        mapping.pieceFor(piece.front) !== piece ||
        piece.walls.some((w) => mapping.pieceFor(w.face) !== piece)
      )
        throw Error("wrong owner for a face");
      if (
        locate(piece.region, at(left ? 0.5 : 3.5, 2)) !== "material" ||
        piece.walls.some((edge) => edge.start.x !== (left ? x : x + 10))
      )
        throw Error("moved packed face");
    }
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
    if (mapping.pieceFor({ ...right.front, id: Symbol() }) !== undefined)
      throw Error("missing face");
    const wrongDomain = { ...right.front, domain: "point" } as const;
    for (const test of [
      // @ts-expect-error Same key in another representation is a different face.
      () => mapping.sourceAt(other),
      // @ts-expect-error The other representation reused a face key.
      () => mapping.pieceFor(other.face),
      // @ts-expect-error A point cannot identify a face even with its key.
      () => mapping.pieceFor(wrongDomain),
      // @ts-expect-error Both queries require the declared domain.
      () => mapping.sourceAt({ ...pin.value, face: wrongDomain }),
    ]) {
      try {
        test();
        throw Error("invalid face accepted");
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
      }
    }
  }
}

// The corner at the foot of the seam occurs on two independent faces.
const { pieces: halves } = mapCut(
  front,
  pieces,
  cut(plate, at(2, 0), at(2, 1)),
);
const corners = halves.map(({ front, region }) => {
  const loop = region.contours[0]!;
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
  [a.face.id, { index: a.index, offset: 0 }],
  [b.face.id, { index: b.index, offset: 2 }],
]);
const uv: Attribute<typeof a, Point<"artwork">> = {
  representation: pieces,
  domain: "corner",
  read(c) {
    const row = positions.get(c.face.id);
    if (!row || c.face.representation !== pieces || row.index !== c.index)
      throw Error("retired corner");
    const i = row.offset;
    return { frame: "artwork", x: rows[i]!, y: rows[i + 1]! };
  },
};
const retained = uv.read(a);
if (retained.x !== 0 || uv.read(b).x !== 1) throw Error("shared coordinates");
rows.copyWithin(4, 0, 2);
positions.set(a.face.id, { index: a.index, offset: 4 });
rows[0] = 99;
rows[4] = 0.5;
if (
  uv.read({ ...a, face: { ...a.face } }).x !== 0.5 ||
  uv.read({ ...b, face: { ...b.face } }).x !== 1
)
  throw Error("adjacent changed");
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
const edge = halvesOfTri[0]!.newEdges[0]!;
const tip = edge.start.y < edge.end.y ? edge.start : edge.end;
for (const offset of [0, 10, 2 ** 53]) {
  const transfer = mapCut(front, pieces, halvesOfTri, () =>
    displayed(offset, offset),
  );
  for (const piece of transfer.pieces) {
    const wall = piece.walls[0]!;
    if (
      transfer.sourceAt({ face: wall.face, local: { ...wall.start } }) !==
      "new surface"
    )
      throw Error("displaced wall");
  }
  const matches = transfer.survivors({ face: front, local: tip });
  if (matches.kind !== "shared") throw Error("rounded seam");
  for (const match of matches.choices) {
    const from = transfer.sourceAt(match);
    if (
      !from ||
      from === "new surface" ||
      locate(tri, from.local) !== "boundary"
    )
      throw Error("lost corner");
  }
}

// The local origin of a clipped face can be uncovered. Its interior still
// inherits artwork, even when another row comes first.
const bevel = new Region(sheet, [
  [at(1, 0), at(4, 0), at(4, 3), at(0, 3), at(0, 1)],
]);
const slices = cut(bevel, at(2, 0), at(2, 1));
for (const order of [slices, slices.slice().reverse()]) {
  const mapping = mapCut(front, pieces, order);
  const ink = lettering<typeof sheet, typeof pieces, string>(
    mapping,
    (p) => p.local.x + "," + p.local.y,
    "bare",
  );
  const near = mapping.survivors(mark(0.75, 0.75));
  if (
    near.kind !== "unique" ||
    ink(near.value) !== "0.75,0.75" ||
    ink(point(near.value.face, 0, 0)) !== undefined ||
    ink(point(near.value.face, 0.25, 0.25)) !== undefined
  )
    throw Error("bevel coverage");
}

const large = 2 ** 53;
const unit = new Region(sheet, [[at(0, 0), at(1, 0), at(1, 1), at(0, 1)]]);
const placed = mapCut(front, pieces, cut(unit, at(0.5, 0), at(0.5, 1)), () =>
  displayed(large, large),
);
const segment = placed.pieces[0]!.walls[0]!;
const end = { face: segment.face, local: segment.end };
if (
  segment.start.y !== segment.end.y ||
  sameSurfacePoint({ ...end, local: segment.start }, end) ||
  sameSurfacePoint({ ...end, face: placed.pieces[0]!.front }, end) ||
  !sameSurfacePoint(captureSurfacePoint(end), end)
)
  throw Error("lost exact wall endpoints");
const low = large - 2,
  high = large + 2;
const panel = new Region(pieces, [
  [
    displayed(low, low),
    displayed(high, low),
    displayed(high, high),
    displayed(low, high),
  ],
]);
const widths = cut(panel, segment.start, segment.end)
  .map((part) => measure(part.region).area)
  .sort((a, b) => a - b);
if (widths.join() !== "6,10") throw Error("lost placed cut line");
