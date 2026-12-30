import type { Point } from "./description.js";
import { insideCone } from "./binary.js";

export type Bearing = readonly [x: number, y: number];

export interface DirectionalSource<F> {
  readonly at: Point<F>;
  readonly forward: Bearing;
}

function checkBearing(x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || (!x && !y))
    throw RangeError("expected a finite, nonzero bearing");
}

export function unitBearing([x, y]: Bearing): Bearing {
  checkBearing(x, y);
  const scale = Math.max(Math.abs(x), Math.abs(y));
  const u = x / scale;
  const v = y / scale;
  const length = Math.hypot(u, v);
  return Object.freeze([u / length, v / length]);
}

interface Local<Id extends symbol> {
  readonly local: Id;
}
type SourceFrame = "world" | Local<symbol>;

export function directionalSource(
  at: Point<"world">,
  forward: Bearing,
): DirectionalSource<"world">;
export function directionalSource<const Id extends symbol>(
  at: Point<Local<Id>>,
  forward: Bearing,
): DirectionalSource<Local<Id>>;
export function directionalSource(
  { frame, x, y }: Point<SourceFrame>,
  [dx, dy]: Bearing,
): DirectionalSource<SourceFrame> {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw RangeError("expected a finite source point");
  checkBearing(dx, dy);
  let coordinates: SourceFrame = "world";
  if (frame !== "world") {
    const local = frame?.local;
    if (typeof local !== "symbol")
      throw RangeError("expected a body frame or world coordinates");
    coordinates = Object.freeze({ local });
  }
  return Object.freeze({
    at: Object.freeze({ frame: coordinates, x, y }),
    forward: Object.freeze([dx, dy] as const),
  });
}

export function cone(
  source: DirectionalSource<"world">,
  minimumCosine: number,
): (probe: Point<"world">) => boolean {
  const { at, forward } = directionalSource(source.at, source.forward);
  if (at.frame !== "world")
    throw RangeError("expected world source coordinates");
  if (!Number.isFinite(minimumCosine) || Math.abs(minimumCosine) > 1)
    throw RangeError("expected a cone cosine between -1 and 1");
  const contains = insideCone(
    at.x,
    at.y,
    forward[0],
    forward[1],
    minimumCosine,
  );
  return ({ frame, x, y }) => {
    if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
      throw RangeError("expected a finite world probe");
    return contains(x, y);
  };
}
