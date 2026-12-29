import {
  translatedPartition,
  type Face,
  type SurfacePoint,
  type FacePatch,
} from "@promptctl/candymotion";
const sheet = Symbol("sheet"),
  pieces = Symbol("pieces");
function face<R extends symbol>(representation: R, name: string): Face<R> {
  return { representation, domain: "face", id: Symbol(name) };
}
const front = face(sheet, "front"),
  back = face(sheet, "removed backing");
const left = face(pieces, "left"),
  right = face(pieces, "right");
const cut = face(pieces, "cut on right");
type Source = SurfacePoint<typeof sheet>;
type Fragment = SurfacePoint<typeof pieces>;
const source = (x: number, y: number): Source => ({
  face: front,
  local: { frame: sheet, x, y },
});
const fragment = (
  face: Face<typeof pieces>,
  x: number,
  y: number,
): Fragment => ({
  face,
  local: { frame: pieces, x, y },
});

// [LAW:locality-or-seam] Only the supplier understands the packed records.
// Each row holds the inherited face index, source x offset and notch start.
const rows = new Float64Array([0, 0, 1, 1, 2, 0]);
const faces = [left, right];
type Patch = FacePatch<typeof sheet, typeof pieces>;
function* records(): IterableIterator<readonly [symbol, Patch]> {
  for (let start = 0; start < rows.length; start += 3) {
    const [index, offset, notch] = rows.subarray(start, start + 3);
    if (index === undefined || offset === undefined || notch === undefined)
      throw Error("missing face record");
    const face = faces[index];
    if (!face) throw Error("missing face");
    yield [
      face.id,
      {
        origin: source(offset, 0),
        covers: ({ x, y }) =>
          x >= 0 &&
          x <= 2 &&
          y >= 0 &&
          y <= 4 &&
          (y <= 1 || y >= 3 || (notch === 0 ? x >= 1 : x <= 1)),
      },
    ];
  }
  yield [
    cut.id,
    {
      origin: "new surface",
      covers: ({ x, y }) =>
        x === 0 && ((y >= 0 && y <= 1) || (y >= 3 && y <= 4)),
    },
  ];
}
const patches = {
  [Symbol.iterator]: records,
  get(id: symbol) {
    for (const [face, patch] of records()) if (face === id) return patch;
    return undefined;
  },
};
const split = translatedPartition(sheet, pieces, patches);

export {
  sheet,
  pieces,
  front,
  back,
  left,
  right,
  cut,
  source,
  fragment,
  rows,
  faces,
  patches,
  split,
  type Source,
  type Fragment,
  type Patch,
};
