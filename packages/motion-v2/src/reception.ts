import type { BoxShape } from "./box.js";
import type { Connection } from "./connection.js";
import type { Point, Step } from "./description.js";
import type { LocalFrame } from "./physical-point.js";
import {
  pointVelocity,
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

interface Request<S extends symbol> {
  readonly parcel: BodyId<S>;
  readonly pickup: BodyId<S>;
  readonly action: LatchAction;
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
  readonly action: LatchAction;

  constructor({ parcel, pickup, action }: Request<S>) {
    if (
      typeof parcel !== "symbol" ||
      typeof pickup !== "symbol" ||
      parcel === pickup
    )
      throw RangeError("expected distinct reception bodies");
    const { kind, key, contacts } = action;
    if (
      kind !== "latch" ||
      typeof key !== "symbol" ||
      typeof contacts !== "boolean"
    )
      throw RangeError("expected a fixed latch and its contact policy");
    this.parcel = parcel;
    this.pickup = pickup;
    this.action = Object.freeze({ kind, key, contacts });
    Object.freeze(this);
  }
}

export function reception<const S extends symbol>(request: {
  readonly parcel: BodyId<S>;
  readonly pickup: BodyId<NoInfer<S>>;
  readonly action: LatchAction;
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
) & { readonly steps: readonly Step[] };

type Motion = RigidMotion & { readonly id: BodyId };

export function witness(
  hit: Pick<ReceptionWitness, "time" | "a" | "b">,
  left: Motion,
  right: Motion,
): ReceptionWitness {
  const atA = Object.freeze(worldPoint(left, hit.a));
  const atB = Object.freeze(worldPoint(right, hit.b));
  const a = pointVelocity(left, hit.a);
  const b = pointVelocity(right, hit.b);
  return Object.freeze({
    ...hit,
    atA,
    atB,
    relative: Object.freeze({
      frame: "world",
      xPerSecond: a.xPerSecond - b.xPerSecond,
      yPerSecond: a.yPerSecond - b.yPerSecond,
    }),
    separation: Math.hypot(atA.x - atB.x, atA.y - atB.y),
  });
}

// Each common contact axis needs inward motion. A horizontal edge, vertical
// edge and corner use the same condition on their own supporting axes.
export function inward(hit: ReceptionWitness, left: BoxShape, right: BoxShape) {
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
