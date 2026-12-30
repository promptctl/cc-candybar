import {
  cone,
  unitBearing,
  type DirectionalSource,
  type Field,
  type Point,
  type Tick,
} from "@promptctl/candymotion";

export const tick = (value: number): Tick => ({
  unit: "simulation tick",
  value,
});
export const point = (x: number, y: number): Point<"world"> => ({
  frame: "world",
  x,
  y,
});

export interface SourceReading {
  readonly tick: number;
  readonly x: number;
  readonly y: number;
  readonly u: number;
  readonly v: number;
  readonly inside: boolean;
}

export function fan(source: DirectionalSource<"world">): Field<SourceReading> {
  const contains = cone(source, 0.9);
  const { x, y } = source.at;
  const [u, v] = unitBearing(source.forward);
  return {
    sample(at, time) {
      return Object.freeze({
        tick: time.value,
        x,
        y,
        u,
        v,
        inside: contains(at),
      });
    },
  };
}

export interface SourcePlacement {
  readonly id: symbol;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}
export function poseAt(pose: SourcePlacement | undefined) {
  if (!pose) return;
  const { id, x, y, angle } = pose;
  return { id, x, y, angle };
}
export function samePose(
  a: SourcePlacement | undefined,
  b: SourcePlacement | undefined,
) {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.id === b.id &&
      a.x === b.x &&
      a.y === b.y &&
      a.angle === b.angle)
  );
}
