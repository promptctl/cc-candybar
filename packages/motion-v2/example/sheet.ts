import {
  partitionSheet,
  type Face,
  type SurfacePoint,
} from "@promptctl/candymotion";

const stock = Symbol("stencil"),
  pieces = Symbol("tiles");
const face: Face<typeof stock> = {
  id: Symbol(),
  domain: "face",
  representation: stock,
};
const original = (x: number, y: number): SurfacePoint<typeof stock> => ({
  face,
  local: { frame: stock, x, y },
});
const { faces, partition } = partitionSheet(
  face,
  pieces,
  { x: 10, y: 20, w: 6, h: 2 },
  (y) => ({ left: y === 20 ? 10 : 14, right: 16 }),
  (box) => (box.w > 3 ? { axis: "x", offset: 3 } : undefined),
);
if (faces.length !== 2 || faces[0]!.area !== 3 || faces[1]!.area !== 5)
  throw Error("Uncovered paper counted as material");
if (partition.survivors(original(13, 20.5)).kind !== "shared")
  throw Error("Lost the second seam face");
if (partition.survivors(original(12, 21.5)).kind !== "missing")
  throw Error("A cut restored a missing corner");
const point = partition.survivors(original(15, 21.5));
if (point.kind !== "unique" || point.value.local.x !== 2)
  throw Error("Wrong tile location");
const ink = partition.sourceAt(point.value);
if (
  !ink ||
  ink === "new surface" ||
  ink.local.x !== 15 ||
  ink.face.id !== face.id
)
  throw Error("Ink jumped between sheets");

// A packed provider reuses its cursor. Even reversing which axis was cut
// should leave the occupied area and input coordinates unchanged.
const cursor = { left: 0, right: 16 };
class Stencil {
  get representation(): typeof stock {
    return stock;
  }
  get domain() {
    return "face" as const;
  }
  get id() {
    return face.id;
  }
  get x() {
    return 10;
  }
  get y() {
    return 20;
  }
  get w() {
    return 6;
  }
  get h() {
    return 2;
  }
}
const stencil = new Stencil();
const stacked = partitionSheet(
  stencil,
  pieces,
  stencil,
  (y) => {
    cursor.left = y === 20 ? 10 : 14;
    return cursor;
  },
  (box) => (box.h === 2 ? { axis: "y", offset: 1 } : undefined),
);
cursor.right = 10;
if (
  stacked.faces.reduce((sum, p) => sum + p.area, 0) !== 8 ||
  stacked.partition.survivors(original(11, 20.5)).kind !== "unique"
)
  throw Error("Changing the row provider moved the cut");

const hollow = partitionSheet(
  face,
  pieces,
  { x: 10, y: 20, w: 6, h: 2 },
  (y) => ({ left: 12, right: y === 20 ? 12 : 14 }),
  () => undefined,
);
if (
  hollow.faces[0]?.area !== 2 ||
  hollow.partition.survivors(original(12, 20.5)).kind !== "missing"
)
  throw Error("A zero-width interval cannot carry ink");
