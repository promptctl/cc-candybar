import {
  materialFrame,
  sameRegion,
  type FootprintCoverage,
  type Obstacle,
} from "@promptctl/candymotion";
import { packedRegion } from "./glasswing-pane.js";

export const leftShutter = Symbol("Left shutter");
export const rightShutter = Symbol("Right shutter");
export const duplicateShutter = Symbol("Duplicate left shutter");

export type ShutterSelection<R extends symbol> = readonly Obstacle<R>[];

export function captureShutters<R extends symbol>(
  rows: ShutterSelection<R>,
): ShutterSelection<R> {
  const captured: Obstacle<R>[] = [];
  const count = rows.length;
  for (let index = 0; index < count; index++) {
    const { id, region } = rows[index]!;
    captured.push(Object.freeze({ id, region }));
  }
  return Object.freeze(captured);
}

export function sameShutters(
  a: ShutterSelection<symbol>,
  b: ShutterSelection<symbol>,
) {
  if (a.length !== b.length) return false;
  const remaining = new Map(a.map(({ id, region }) => [id, region]));
  for (const { id, region } of b) {
    const earlier = remaining.get(id);
    if (!earlier || !sameRegion(earlier, region)) return false;
    remaining.delete(id);
  }
  return remaining.size === 0;
}

export function permitsPassage(
  coverage: Pick<FootprintCoverage<symbol>, "overlapping" | "touching">,
  contact: "allow" | "hold",
) {
  return (
    coverage.overlapping.length === 0 &&
    (contact === "allow" || coverage.touching.length === 0)
  );
}

export function rectangle(
  left: number,
  bottom: number,
  right: number,
  top: number,
) {
  return [left, bottom, right, bottom, right, top, left, top];
}

type Shutter =
  | typeof leftShutter
  | typeof rightShutter
  | typeof duplicateShutter;

export function apertureFrame<R extends symbol>(
  frame: R,
  { reverse = false, offset = 0, turn = false } = {},
) {
  const placed = materialFrame({ frame, x: offset, y: -offset }, 1);
  const at = (x: number, y: number) =>
    placed.material(placed.local(turn ? -y : x, turn ? x : y));
  function shape(...contours: ReadonlyArray<readonly number[]>) {
    return packedRegion(frame, at, contours, reverse);
  }
  function shutter<I extends symbol>(
    id: I,
    ...contours: ReadonlyArray<readonly number[]>
  ): Obstacle<R, I> {
    return Object.freeze({ id, region: shape(...contours) });
  }
  return { at, shape, shutter };
}

export const trials = [
  { id: "ends", label: "Both ends of the wing" },
  { id: "edge", label: "Touching an edge" },
  { id: "corner", label: "Touching a corner" },
  { id: "gap", label: "A clear gap" },
  { id: "contained", label: "A shutter wholly inside the footprint" },
  { id: "hole", label: "A shutter in the opening" },
] as const;

type Trial = (typeof trials)[number]["id"];

export function aperture<R extends symbol>(
  frame: R,
  trial: Trial,
  layout: Parameters<typeof apertureFrame<R>>[1] = {},
) {
  const geometry = apertureFrame(frame, layout);
  const { shape, shutter } = geometry;
  const footprint =
    trial === "hole"
      ? shape(rectangle(-3, -1, 3, 2), rectangle(-2, -0.5, 2, 1.5))
      : shape(rectangle(-3, 0, 3, 1));
  function obstacles(): ReadonlyArray<Obstacle<R, Shutter>> {
    switch (trial) {
      case "ends": {
        const left = rectangle(-3.5, -0.25, -2.5, 1.25);
        return [
          shutter(leftShutter, left),
          shutter(rightShutter, rectangle(2.5, -0.25, 3.5, 1.25)),
          shutter(duplicateShutter, left),
        ];
      }
      case "edge":
        return [shutter(rightShutter, rectangle(3, 0.25, 3.5, 0.75))];
      case "corner":
        return [shutter(rightShutter, rectangle(3, 1, 3.5, 1.25))];
      case "gap":
        return [shutter(rightShutter, rectangle(3.125, 0.25, 3.5, 0.75))];
      case "contained":
        return [shutter(rightShutter, rectangle(1, 0.25, 2, 0.75))];
      case "hole":
        return [shutter(rightShutter, rectangle(-1, 0, 1, 1))];
    }
  }
  return { ...geometry, footprint, obstacles: obstacles() };
}
