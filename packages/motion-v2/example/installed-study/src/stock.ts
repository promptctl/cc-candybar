import {
  Region,
  bonded,
  centroid,
  dividePlate,
  plateFrame,
  plateMass,
  type Point,
} from "@promptctl/candymotion";
import { present } from "./measure.js";

export const variants = {
  ring: {
    cutX: 0,
    density: 1,
    layout: "dust packed, peer columns",
    push: 2,
    field: "cone",
  },
  offset: {
    cutX: -0.5,
    density: 1.5,
    layout: "dust columns, peer packed",
    push: 3,
    field: "channel",
  },
} as const;
export type Variant = keyof typeof variants;

export function stockOf(variant: Variant) {
  const spec = variants[variant];
  const frame = Symbol("plate material");
  const at = (x: number, y: number): Point<typeof frame> => ({ frame, x, y });
  const loop = (coords: readonly (readonly [number, number])[]) =>
    coords.map(([x, y]) => at(x, y));
  const source = new Region(frame, [
    loop([
      [-2, -2],
      [2, -2],
      [2, 2],
      [-2, 2],
    ]),
    loop([
      [-1, -1],
      [-1, 1],
      [1, 1],
      [1, -1],
    ]),
  ]);
  const division = dividePlate(source, at(spec.cutX, -3), at(spec.cutX, 3));
  const left = present(
    division.parts.find((part) => centroid(part.region).x < spec.cutX),
    "hinge material",
  );
  const right = present(
    division.parts.find((part) => centroid(part.region).x > spec.cutX),
    "marked material",
  );
  const upperKey = Symbol("bridge upper"),
    lowerKey = Symbol("bridge lower");
  const links = bonded(
    [left.id, right.id],
    [
      { key: upperKey, a: left.id, b: right.id },
      { key: lowerKey, a: left.id, b: right.id },
    ],
  );
  const material = { metresPerUnit: 1, kilogramsPerSquareMetre: spec.density };
  return {
    variant,
    spec,
    source,
    division,
    left,
    right,
    links,
    upper: present(
      links.bonds.find((b) => b.key === upperKey),
      "upper bridge",
    ),
    lower: present(
      links.bonds.find((b) => b.key === lowerKey),
      "lower bridge",
    ),
    hinge: at(-1.55, 1.75),
    ink: at(1.5, 0.35),
    material,
    parentMass: plateMass(source, material),
    leftMass: plateMass(left.region, material),
    rightMass: plateMass(right.region, material),
    parentFrame: plateFrame(source, 1),
    leftFrame: plateFrame(left.region, 1),
    rightFrame: plateFrame(right.region, 1),
  };
}
