import type { BoxShape } from "./box.js";
import {
  bodyPointVelocity,
  type CollectedParcel,
  type MassReading,
} from "./body-mass.js";
import type { Connection } from "./connection.js";
import type { Point, Step } from "./description.js";
import { firstEncounter, type TranslatingBox } from "./encounter.js";
import type { LocalFrame } from "./physical-point.js";
import {
  lever,
  worldPoint,
  type RigidMotion,
  type Velocity,
} from "./placement.js";
import type { BodyId } from "./roster.js";

interface LatchAction {
  readonly kind: "latch";
  readonly key: symbol;
  readonly contacts: boolean;
}

type Action =
  | LatchAction
  | { readonly kind: "collect" }
  | { readonly kind: "outlet" };

interface Request<S extends symbol> {
  readonly parcel: BodyId<S>;
  readonly pickup: BodyId<S>;
  readonly action: Action;
}

const issued = Symbol.for("@promptctl/candymotion/reception");

// [LAW:types-are-the-program] A reception is an explicit instruction.
// Extra properties on an ordinary point load cannot select this path.
export class Reception<S extends symbol = symbol> implements Request<S> {
  readonly #issued = true;
  private get [issued]() {
    return this.#issued;
  }
  static is(value: object): value is Reception {
    return issued in value && value[issued] === true;
  }

  readonly parcel: BodyId<S>;
  readonly pickup: BodyId<S>;
  readonly action: Action;

  constructor({ parcel, pickup, action }: Request<S>) {
    if (
      typeof parcel !== "symbol" ||
      typeof pickup !== "symbol" ||
      parcel === pickup
    )
      throw RangeError("expected distinct reception bodies");
    this.parcel = parcel;
    this.pickup = pickup;
    const { kind } = action;
    if (kind === "latch") {
      const { key, contacts } = action;
      if (typeof key !== "symbol" || typeof contacts !== "boolean")
        throw RangeError("expected a fixed latch and its contact policy");
      this.action = Object.freeze({ kind, key, contacts });
    } else if (kind === "collect" || kind === "outlet")
      this.action = Object.freeze({ kind });
    else throw RangeError("unknown reception action");
    Object.freeze(this);
  }
}

export function reception<const S extends symbol>(request: {
  readonly parcel: BodyId<S>;
  readonly pickup: BodyId<NoInfer<S>>;
  readonly action: Action;
}): Reception<S> {
  return new Reception(request);
}

export function captureReception<S extends symbol>(
  request: Reception<S>,
): Reception<S> {
  if (!Reception.is(request)) throw RangeError("expected an issued reception");
  return request;
}

type Anchor<S extends symbol> = Point<LocalFrame<BodyId<S>>>;

export interface ReceptionWitness<S extends symbol = symbol> {
  readonly time: Step;
  readonly a: Anchor<S>;
  readonly b: Anchor<S>;
  readonly atA: Point<"world">;
  readonly atB: Point<"world">;
  readonly relative: Velocity;
  readonly separation: number;
}

export type ReceptionResult<S extends symbol = symbol> = (
  | { readonly kind: "none" }
  | { readonly kind: "miss"; readonly witness: ReceptionWitness<S> }
  | {
      readonly kind: "latched";
      readonly witness: ReceptionWitness<S>;
      readonly connection: Connection<S>;
    }
  | {
      readonly kind: "collected";
      readonly witness: ReceptionWitness<S>;
      readonly donor: CollectedParcel<BodyId<S>>;
      readonly received: MassReading<BodyId<S>>;
    }
  | {
      readonly kind: "exited";
      readonly witness: ReceptionWitness<S>;
      readonly donor: CollectedParcel<BodyId<S>>;
    }
) & { readonly steps: readonly Step[] };

type Motion = RigidMotion & {
  readonly id: BodyId;
  readonly mass: MassReading<BodyId> | undefined;
};

function witness(
  hit: Pick<ReceptionWitness, "time" | "a" | "b">,
  left: Motion,
  right: Motion,
): ReceptionWitness {
  const atA = Object.freeze(worldPoint(left, hit.a));
  const atB = Object.freeze(worldPoint(right, hit.b));
  const a = bodyPointVelocity(left, hit.a);
  const b = bodyPointVelocity(right, hit.b);
  const armA = lever(left, hit.a);
  const armB = lever(right, hit.b);
  return Object.freeze({
    time: hit.time,
    a: hit.a,
    b: hit.b,
    atA,
    atB,
    relative: Object.freeze({
      frame: "world",
      xPerSecond: a.xPerSecond - b.xPerSecond,
      yPerSecond: a.yPerSecond - b.yPerSecond,
    }),
    // Measure the relative gap before adding small arms to world origins.
    separation: Math.hypot(
      left.x - right.x + (armA.x - armB.x),
      left.y - right.y + (armA.y - armB.y),
    ),
  });
}

// Each common contact axis needs inward motion. A horizontal edge, vertical
// edge and corner use the same condition on their own supporting axes.
function inward(hit: ReceptionWitness, left: BoxShape, right: BoxShape) {
  const { a, b, relative } = hit;
  function face(a: number, b: number, first: number, second: number) {
    if (
      Math.abs(a) === first &&
      Math.abs(b) === second &&
      Math.sign(a) !== Math.sign(b)
    )
      return Math.sign(a);
    return 0;
  }
  const x = face(a.x, b.x, left.halfWidth, right.halfWidth);
  const y = face(a.y, b.y, left.halfHeight, right.halfHeight);
  return (
    Boolean(x || y) &&
    (!x || relative.xPerSecond * x > 0) &&
    (!y || relative.yPerSecond * y > 0)
  );
}

export function axisAlignedTranslation({
  angle,
  spin,
}: Pick<RigidMotion, "angle" | "spin">) {
  return angle === 0 && spin === 0;
}

interface TranslatingMotion {
  readonly shape: BoxShape;
  readonly pose: Motion;
}

function declared({ shape, pose }: TranslatingMotion): TranslatingBox<BodyId> {
  return {
    id: pose.id,
    shape,
    at: { frame: "world", x: pose.x, y: pose.y },
    velocity: { frame: "world", xPerSecond: pose.vx, yPerSecond: pose.vy },
  };
}

// [LAW:locality-or-seam] Placement and relative motion determine whether
// a predicted meeting is realized. This check needs neither a native
// handle nor the action the assembly will take on meeting.
export function approach(
  a: TranslatingMotion,
  b: TranslatingMotion,
  horizon: Step,
) {
  if (!axisAlignedTranslation(a.pose) || !axisAlignedTranslation(b.pose))
    return;
  const hit = firstEncounter(declared(a), declared(b), horizon);
  if (hit.kind !== "entry") return;
  const leftShape = a.shape;
  const rightShape = b.shape;
  return {
    time: hit.time,
    check(left: Motion, right: Motion, time = hit.time) {
      const actual = witness({ time, a: hit.a, b: hit.b }, left, right);
      if (
        axisAlignedTranslation(left) &&
        axisAlignedTranslation(right) &&
        actual.separation <= 2e-5 &&
        inward(actual, leftShape, rightShape)
      )
        return {
          kind: "meeting" as const,
          witness: actual,
          angle: right.angle - left.angle,
        };
      return { kind: "miss" as const, witness: actual };
    },
  };
}
