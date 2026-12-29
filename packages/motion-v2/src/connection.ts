import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import type { BodyId } from "./point-load.js";
import type { Roster } from "./roster.js";
import { finite } from "./native.js";

declare const admitted: unique symbol;
export type ConnectionId = symbol & { readonly [admitted]: true };

// The local frame names the endpoint. There is no second target to keep in sync.
type Anchor<S extends symbol> = Point<{ readonly local: BodyId<S> }>;
export interface Fasten<S extends symbol = symbol> {
  readonly kind: "fasten";
  readonly key: symbol;
  readonly a: Anchor<S>;
  readonly b: Anchor<S>;
  /** B's orientation relative to A in counterclockwise radians. */
  readonly angle: number;
  readonly contacts: boolean;
}

export type Connection<S extends symbol = symbol> = Fasten<S> & {
  readonly id: ConnectionId;
};

type Joints = ReadonlyMap<
  symbol,
  {
    readonly reading: Connection;
    readonly handle: number;
  }
>;

export class Connections {
  constructor(private readonly joints: Joints = new Map()) {}

  readonly connection = (key: symbol) => this.joints.get(key)?.reading;

  requireFree(id: symbol) {
    for (const {
      reading: { a, b },
    } of this.joints.values())
      if (a.frame.local === id || b.frame.local === id)
        throw RangeError("body required by a live connection");
  }

  fasten(edit: Fasten, bodies: Pick<Roster, "require">) {
    const { key, contacts } = edit;
    if (typeof key !== "symbol" || this.joints.has(key))
      throw RangeError("missing or occupied connection key");
    if (typeof contacts !== "boolean")
      throw RangeError("expected pair contact policy");
    const a = anchor(edit.a);
    const b = anchor(edit.b);
    const angle = finite(edit.angle);
    const left = bodies.require(a.frame.local);
    const right = bodies.require(b.frame.local);
    if (left.handle === right.handle || !(left.dynamic || right.dynamic))
      throw RangeError("expected distinct bodies and a moving end");

    const reading: Connection = Object.freeze({
      kind: "fasten",
      key,
      a,
      b,
      angle,
      contacts,
      id: Symbol("connection") as ConnectionId,
    });
    return (world: R.World, joint: typeof R.JointData) => {
      const first = world.getRigidBody(left.handle);
      const second = world.getRigidBody(right.handle);
      const link = world.createImpulseJoint(
        joint.fixed(a, angle, b, 0),
        first,
        second,
        true,
      );
      if (!contacts) {
        link.setContactsEnabled(false);
        // The fork otherwise retains solver contacts cached before this joint.
        // Each assembly body has one collider. Refresh its pairs in place.
        const collider = (left.dynamic ? first : second).collider(0);
        collider.setTranslationWrtParent(collider.translationWrtParent()!);
      }
      return new Connections(
        new Map(this.joints).set(key, { reading, handle: link.handle }),
      );
    };
  }
}
function anchor({ frame, x, y }: Anchor<symbol>) {
  return Object.freeze({
    frame: Object.freeze({ local: frame.local }),
    x: finite(x),
    y: finite(y),
  });
}
