import type { Point } from "./description.js";
import { capture, compare } from "./planar.js";
import { sameRegion, type Region } from "./region.js";

export interface LocalFrame<Id extends symbol> {
  readonly local: Id;
}

export type PhysicalPointFrame<Id extends symbol = symbol> =
  | "world"
  | LocalFrame<Id>;

const material = Symbol.for("@promptctl/candymotion/material-anchor");
interface MaterialAnchor {
  readonly region: Region<symbol>;
  readonly scale: number;
  readonly at: Point<symbol>;
  readonly body: Point<LocalFrame<symbol>>;
}
interface MaterialPoint {
  readonly [material]?: MaterialAnchor;
}

// [LAW:one-source-of-truth] Carry the declared stock point with its body
// projection. A bare body offset has no material association.
export function withMaterialPoint<Frame extends LocalFrame<symbol>>(
  point: Point<Frame>,
  region: Region<symbol>,
  scale: number,
  at: Point<symbol>,
): Point<Frame> {
  const body = capture(point.frame, point);
  Object.freeze(body.frame);
  const anchor = Object.freeze({
    region,
    scale,
    at: capture(region.representation, at),
    body,
  });
  return Object.freeze({ ...body, [material]: anchor });
}

export function materialPoint(
  point: Point<PhysicalPointFrame>,
): MaterialAnchor | undefined {
  const anchor =
    material in point ? (point as MaterialPoint)[material] : undefined;
  return anchor &&
    point.frame !== "world" &&
    point.frame.local === anchor.body.frame.local &&
    compare(point, anchor.body) === 0
    ? anchor
    : undefined;
}

export function onMaterial(
  mark: MaterialAnchor,
  surface:
    | {
        readonly region: Region<symbol>;
        readonly metresPerUnit: number;
      }
    | undefined,
) {
  return (
    !!surface &&
    mark.scale === surface.metresPerUnit &&
    sameRegion(mark.region, surface.region)
  );
}

export function captureWorldPoint(point: Point<"world">): Point<"world"> {
  if (point.frame !== "world") throw RangeError("expected a world point");
  return capture("world", point);
}

/** Compare physical locations, including retained material offsets. */
export function sameWorldPoint(a: Point<"world">, b: Point<"world">) {
  return compare(captureWorldPoint(a), captureWorldPoint(b)) === 0;
}

// Retain the frame identity and any exact point supplied by a material
// conversion. Lifetime checks belong to the operation using the point.
export function capturePhysicalPoint(point: Point<"world">): Point<"world">;
export function capturePhysicalPoint<Id extends symbol>(
  point: Point<LocalFrame<Id>>,
): Point<LocalFrame<Id>>;
export function capturePhysicalPoint<Id extends symbol>(
  point: Point<PhysicalPointFrame<Id>>,
): Point<PhysicalPointFrame<Id>>;
export function capturePhysicalPoint(
  point: Point<PhysicalPointFrame>,
): Point<PhysicalPointFrame> {
  const frame = point.frame;
  if (frame === "world") return capture(frame, point);
  const local = frame?.local;
  if (typeof local !== "symbol")
    throw RangeError("expected a body frame or world coordinates");
  const body = capture(Object.freeze({ local }), point);
  const anchor =
    material in point ? (point as MaterialPoint)[material] : undefined;
  // [LAW:one-source-of-truth] Validate against the admitted snapshot.
  // Reading the provider again can yield a different coordinate or frame.
  const captured = anchor && Object.freeze({ ...body, [material]: anchor });
  return captured && materialPoint(captured) ? captured : body;
}
