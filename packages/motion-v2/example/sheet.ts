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
