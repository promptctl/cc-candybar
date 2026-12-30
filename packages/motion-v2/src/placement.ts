import {
  inUnit,
  type Point,
  type Quantity,
  type Tick,
  type WorldVector,
} from "./description.js";
import { fieldContext, type Field } from "./field.js";
import { capturePoint } from "./geometry.js";
import { centroid, type Region } from "./region.js";
import { fraction } from "./binary.js";
import { capture, linearCombination } from "./planar.js";
import {
  checkBearing,
  directionalSource,
  unitBearing,
  type DirectionalSource,
} from "./source.js";
import {
  capturePhysicalPoint,
  captureWorldPoint,
  type LocalFrame,
} from "./physical-point.js";

function rotation(angle: number) {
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

function rotated(at: Centre, { cos, sin }: ReturnType<typeof rotation>) {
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
  function material(point: Point<typeof coordinates>): Point<S> {
    if (point.frame !== coordinates)
      throw RangeError("foreign body coordinates");
    return linearCombination(
      frame,
      capture(coordinates, point),
      fromMetres,
      zero,
      [1n, 1n],
    );
  }
  function world(
    at: Point<S>,
    pose: { readonly x: number; readonly y: number; readonly angle: number },
  ): Point<"world"> {
    return placed(pose, metres(at));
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
  return { local, metres, material, world, motion, on };
}

export interface RigidMotion extends Centre, Motion {
  readonly angle: number;
}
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
function placed(
  origin: Centre & { readonly angle: number },
  point: Centre,
): Point<"world"> {
  return translated(origin, rotated(point, rotation(origin.angle)));
}

function translated(origin: Centre, arm: Centre): Point<"world"> {
  return { frame: "world", x: origin.x + arm.x, y: origin.y + arm.y };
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
  requireLocal(pose, point.frame);
  return placed(pose, point);
}

export function mountedSource<const P extends Centre & Orientation<symbol>>(
  { id, x, y, angle }: P,
  source: DirectionalSource<LocalFrame<NoInfer<P["id"]>>>,
): DirectionalSource<"world"> {
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw RangeError("expected a finite pose position");
  const at = capturePhysicalPoint(source.at);
  requireLocal({ id }, at.frame);
  const axes = rotation(angle);
  const origin = translated({ x, y }, rotated(at, axes));
  const [dx, dy] = source.forward;
  checkBearing(dx, dy);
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

export interface VectorFieldPlacement<F extends symbol> {
  readonly frame: F;
  readonly origin: Point<"world">;
  readonly angle: number;
}

export interface LocalVector<F extends symbol, U extends string> {
  readonly frame: F;
  readonly x: Quantity<U>;
  readonly y: Quantity<U>;
}

// The probe is a point relative to the source. The measured vector only rotates.
export function placedVectorField<
  const F extends symbol,
  const U extends string,
>(
  { frame, origin, angle }: VectorFieldPlacement<F>,
  unit: U,
  law: (
    at: Point<NoInfer<F>>,
    when: Tick,
  ) => LocalVector<NoInfer<F>, NoInfer<U>> | undefined,
): Field<WorldVector<U> | undefined> {
  if (typeof frame !== "symbol")
    throw RangeError("expected a local field frame");
  if (typeof unit !== "string" || unit.trim() === "")
    throw RangeError("expected a declared vector unit");
  const centre = captureWorldPoint(origin);
  const axes = rotation(angle);
  const inverse = { cos: axes.cos, sin: -axes.sin };
  return Object.freeze<Field<WorldVector<U> | undefined>>({
    sample(point, time) {
      const { at, when } = fieldContext(point, time);
      const local = rotated(lever(centre, at), inverse);
      if (!Number.isFinite(local.x) || !Number.isFinite(local.y))
        throw RangeError("unrepresentable field probe");
      const measured = law(Object.freeze({ frame, ...local }), when);
      if (measured === undefined) return;
      if (measured?.frame !== frame)
        throw RangeError("expected a vector in this field frame");
      const x = inUnit(unit, measured.x);
      const y = inUnit(unit, measured.y);
      const world = rotated({ x, y }, axes);
      if (!Number.isFinite(world.x) || !Number.isFinite(world.y))
        throw RangeError("unrepresentable world vector");
      return Object.freeze({
        frame: "world",
        x: Object.freeze({ unit, value: world.x }),
        y: Object.freeze({ unit, value: world.y }),
      });
    },
  });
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
