import type { Point } from "./description.js";
import type { LocalFrame } from "./physical-point.js";
import {
  lever,
  velocityAtOffset,
  worldPoint,
  type RigidMotion,
  type Velocity,
} from "./placement.js";

export interface MassProperties {
  readonly mass: number;
  readonly inertia: number;
}

export interface MassReading<I extends symbol = symbol> extends MassProperties {
  readonly centre: Point<LocalFrame<I>>;
}

interface MassMotion<I extends symbol> extends RigidMotion {
  readonly id: I;
  readonly mass: MassReading<I> | undefined;
}

// Point velocity needs the centre, even when mass and inertia are unavailable.
export interface CentredMotion<I extends symbol = symbol> extends RigidMotion {
  readonly id: I;
  readonly mass?: Pick<MassReading<I>, "centre"> | undefined;
}

type BodyPoint<I extends symbol> = Point<"world" | LocalFrame<I>>;

// [LAW:single-enforcer] Both point velocities and point loads use the
// current relative centre, which need not be the material origin.
export function bodyArm(
  pose: {
    readonly id: symbol;
    readonly angle: number;
    readonly x: number;
    readonly y: number;
    readonly mass?: Pick<MassReading, "centre"> | undefined;
  },
  at: BodyPoint<symbol>,
) {
  const arm = lever(pose, at);
  if (!pose.mass) return arm;
  const centre = lever(pose, pose.mass.centre);
  return { x: arm.x - centre.x, y: arm.y - centre.y };
}

export function bodyPointVelocity<const M extends CentredMotion<symbol>>(
  motion: M,
  at: BodyPoint<NoInfer<M["id"]>>,
): Velocity {
  return velocityAtOffset(motion, bodyArm(motion, at));
}

export interface CollectedParcel<
  I extends symbol = symbol,
> extends MassProperties {
  readonly id: I;
  readonly centre: Point<"world">;
  readonly velocity: Velocity;
  readonly spin: number;
}

function measure<I extends symbol>({ mass }: MassMotion<I>) {
  if (!mass) throw RangeError("expected a body with mass");
  return mass;
}

// An exported parcel carries its whole state at receipt. This reading
// remains usable after the original body stops receiving commands.
export function parcelOf<const I extends symbol>(
  pose: MassMotion<I>,
): CollectedParcel<I> {
  const { mass, inertia, centre } = measure(pose);
  return Object.freeze({
    id: pose.id,
    mass,
    inertia,
    centre: Object.freeze(worldPoint(pose, centre)),
    velocity: Object.freeze({
      frame: "world" as const,
      xPerSecond: pose.vx,
      yPerSecond: pose.vy,
    }),
    spin: pose.spin,
  });
}

// [LAW:effects-at-boundaries] Use the evolved mass and motion values.
// One new centre accounts for both orbital terms before applying anything.
export function collected(a: MassMotion<symbol>, b: MassMotion<symbol>) {
  const first = measure(a);
  const second = measure(b);
  const left = lever(a, first.centre);
  const right = lever(b, second.centre);
  const ax = a.x - b.x + left.x;
  const ay = a.y - b.y + left.y;
  const mass = first.mass + second.mass;
  const x = (ax * first.mass + right.x * second.mass) / mass;
  const y = (ay * first.mass + right.y * second.mass) / mass;
  const dx = ax - x;
  const dy = ay - y;
  const ex = right.x - x;
  const ey = right.y - y;
  const inertia =
    first.inertia +
    second.inertia +
    first.mass * (dx * dx + dy * dy) +
    second.mass * (ex * ex + ey * ey);
  const angular =
    first.inertia * a.spin +
    second.inertia * b.spin +
    first.mass * (dx * a.vy - dy * a.vx) +
    second.mass * (ex * b.vy - ey * b.vx);
  const cos = Math.cos(b.angle);
  const sin = Math.sin(b.angle);
  return {
    mass,
    inertia,
    centre: { x: x * cos + y * sin, y: y * cos - x * sin },
    velocity: {
      x: (a.vx * first.mass + b.vx * second.mass) / mass,
      y: (a.vy * first.mass + b.vy * second.mass) / mass,
    },
    spin: angular / inertia,
  };
}
