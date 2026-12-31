import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { centroid, type Region } from "./region.js";
import { fraction, type Ratio } from "./binary.js";
import { capture, linearCombination, exactRotatedOffset } from "./planar.js";
import {
  readBearing,
  directionalSource,
  unitBearing,
  type DirectionalSource,
} from "./source.js";
import {
  capturePhysicalPoint,
  captureWorldPoint,
  type LocalFrame,
} from "./physical-point.js";

export function rotation(angle: number) {
  if (!Number.isFinite(angle)) throw RangeError("expected a finite pose angle");
  const quarter = Math.PI / 2;
  // These authored angles name perpendicular or parallel axes exactly.
  switch (angle) {
    case 0:
    case 4 * quarter:
    case -4 * quarter:
      return { cos: 1, sin: 0 };
    case quarter:
    case -3 * quarter:
      return { cos: 0, sin: 1 };
    case 2 * quarter:
    case -2 * quarter:
      return { cos: -1, sin: 0 };
    case 3 * quarter:
    case -quarter:
      return { cos: 0, sin: -1 };
    default:
      return { cos: Math.cos(angle), sin: Math.sin(angle) };
  }
}

export function rotated(at: Centre, { cos, sin }: ReturnType<typeof rotation>) {
  const { x, y } = at;
  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos,
  };
}

// A uniform plate uses its area centroid as the origin at every scale.
export function plateFrame<S extends symbol>(
  region: Region<S>,
  metresPerUnit: number,
) {
  return materialFrame(centroid(region), metresPerUnit);
}

// A captured body origin and a length conversion suffice for a mark.
// No shape, native installation or surface ownership is required.
export function materialFrame<S extends symbol>(
  origin: Point<S>,
  metresPerUnit: number,
) {
  const frame = origin.frame;
  const scale = metresPerUnit;
  const coordinates = Object.freeze({ metres: Symbol("body") });
  function local(x: number, y: number): Point<typeof coordinates> {
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw RangeError("expected finite body metres");
    return { frame: coordinates, x, y };
  }
  if (!(scale > 0) || !Number.isFinite(scale))
    throw RangeError("expected positive metres per unit");
  const zero = capture(frame, origin);
  const toMetres = fraction(scale);
  const units = { zero, toMetres };
  const [top, bottom] = toMetres;
  const fromMetres = [bottom, top] as const;
  const toOrigin = [-top, bottom] as const;
  function project<F>(destination: F, at: Point<S>): Point<F> {
    const point = capturePoint(frame, at);
    return linearCombination(destination, point, toMetres, zero, toOrigin);
  }
  function metres(at: Point<S>) {
    return project(coordinates, at);
  }
  function on<Id extends symbol>(id: Id, at: Point<S>) {
    return project({ local: id } as const, at);
  }
  // [LAW:one-source-of-truth] Invert the same conversion used by on(),
  // retaining exact offsets even when the displayed coordinates coincide.
  function fromOn<Id extends symbol>(
    id: Id,
    point: Point<{ readonly local: Id }>,
  ) {
    if (point.frame.local !== id) throw RangeError("foreign body coordinates");
    return inMaterial(capture(coordinates, point));
  }
  function material(point: Point<typeof coordinates>): Point<S> {
    if (point.frame !== coordinates)
      throw RangeError("foreign body coordinates");
    return inMaterial(capture(coordinates, point));
  }
  function inMaterial(offset: Point<typeof coordinates>): Point<S> {
    return linearCombination(frame, offset, fromMetres, zero, [1n, 1n]);
  }
  function world(at: Point<S>, pose: Placement): Point<"world"> {
    return placed(pose, capturePoint(frame, at), rotation(pose.angle), units);
  }
  function fromWorld(at: Point<"world">, pose: Placement) {
    const offset = exactRotatedOffset(
      coordinates,
      worldCentre(pose),
      captureWorldPoint(at),
      rotation(pose.angle),
      "inverse",
    );
    return inMaterial(offset);
  }
  // Change the centre used to describe a rigid motion. Work with a
  // relative arm before adding the position of the carrier in the world.
  function motion(at: Point<S>, pose: RigidMotion): RigidMotion {
    const { x, y, angle, vx, vy, spin } = pose;
    const arm = rotated(metres(at), rotation(angle));
    const velocity = velocityAtOffset({ vx, vy, spin }, arm);
    return {
      x: x + arm.x,
      y: y + arm.y,
      angle,
      vx: velocity.xPerSecond,
      vy: velocity.yPerSecond,
      spin,
    };
  }
  return { local, metres, material, world, fromWorld, motion, on, fromOn };
}

export interface Placement extends Centre {
  readonly angle: number;
}
export interface RigidMotion extends Placement, Motion {}
interface Centre {
  readonly x: number;
  readonly y: number;
}
interface Orientation<Id extends symbol> {
  readonly id: Id;
  readonly angle: number;
}
interface Motion {
  readonly vx: number;
  readonly vy: number;
  readonly spin: number;
}
function worldCentre({ x, y }: Centre) {
  return captureWorldPoint({ frame: "world", x, y });
}

// The same mark can be a material point, a body attachment or a lamp.
// Preserve its exact position whichever role supplied it.
function placed(
  origin: Centre,
  point: Point<unknown>,
  axes: ReturnType<typeof rotation>,
  units?: { zero: Point<unknown>; toMetres: Ratio },
): Point<"world"> {
  // Keep the offset exact until after scale and translation. Only the
  // requested result needs to fit in the destination coordinates.
  const arm = exactRotatedOffset(
    "world",
    units?.zero ?? { frame: point.frame, x: 0, y: 0 },
    point,
    axes,
    "forward",
  );
  return linearCombination(
    "world",
    worldCentre(origin),
    [1n, 1n],
    arm,
    units?.toMetres ?? [1n, 1n],
  );
}

function requireLocal(
  pose: Pick<Orientation<symbol>, "id">,
  { local }: LocalFrame<symbol>,
) {
  if (typeof local !== "symbol" || local !== pose.id)
    throw RangeError("expected a point on this body");
}

export function worldPoint<const P extends Centre & Orientation<symbol>>(
  pose: P,
  point: Point<LocalFrame<NoInfer<P["id"]>>>,
): Point<"world"> {
  const frame = point.frame;
  requireLocal(pose, frame);
  return placed(pose, capture(frame, point), rotation(pose.angle));
}

export function mountedSource<const P extends Centre & Orientation<symbol>>(
  { id, x, y, angle }: P,
  source: DirectionalSource<LocalFrame<NoInfer<P["id"]>>>,
): DirectionalSource<"world"> {
  const at = capturePhysicalPoint(source.at);
  requireLocal({ id }, at.frame);
  const axes = rotation(angle);
  const origin = placed({ x, y }, at, axes);
  const [dx, dy] = readBearing(source.forward);
  const bearing = rotated({ x: dx, y: dy }, axes);
  const scale = Math.max(Math.abs(dx), Math.abs(dy));
  if (
    Number.isFinite(bearing.x) &&
    Number.isFinite(bearing.y) &&
    (axes.sin === 0 || scale >= 2 ** -1022)
  )
    return directionalSource(origin, [bearing.x, bearing.y]);
  // Only rescale if rotation would overflow or round a subnormal direction.
  const [u, v] = unitBearing([dx, dy]);
  const stable = rotated({ x: u, y: v }, axes);
  return directionalSource(origin, [stable.x, stable.y]);
}

// Keep a carried offset relative, even when adding it to a distant
// world position would erase the displacement.
export function lever(
  pose: Centre | Orientation<symbol>,
  point: Point<"world" | LocalFrame<symbol>>,
) {
  const { frame } = point;
  if (frame === "world" && "x" in pose)
    return { x: point.x - pose.x, y: point.y - pose.y };
  if (frame !== "world" && "id" in pose) {
    requireLocal(pose, frame);
    return rotated(point, rotation(pose.angle));
  }
  throw RangeError("expected a point on this body or in world metres");
}

export interface Velocity {
  readonly frame: "world";
  readonly xPerSecond: number;
  readonly yPerSecond: number;
}
export function pointVelocity<M extends Motion & Centre>(
  motion: M,
  at: Point<"world">,
): Velocity;
export function pointVelocity<const M extends Motion & Orientation<symbol>>(
  motion: M,
  at: Point<LocalFrame<NoInfer<M["id"]>>>,
): Velocity;
export function pointVelocity<
  const M extends Motion & Centre & Orientation<symbol>,
>(motion: M, at: Point<"world" | LocalFrame<NoInfer<M["id"]>>>): Velocity;
export function pointVelocity(
  motion: Motion & (Centre | Orientation<symbol>),
  at: Point<"world" | LocalFrame<symbol>>,
): Velocity {
  return velocityAtOffset(motion, lever(motion, at));
}

export function velocityAtOffset(
  { spin, vx, vy }: Motion,
  arm: Centre,
): Velocity {
  return {
    frame: "world",
    xPerSecond: vx - spin * arm.y,
    yPerSecond: vy + spin * arm.x,
  };
}
