import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import type { BodyId, Roster } from "./roster.js";
import { finite } from "./native.js";

declare const admitted: unique symbol;
export interface ConnectionIdentity<S extends symbol = symbol> {
  readonly [admitted]: S;
}
export type ConnectionId<S extends symbol = symbol> = symbol &
  ConnectionIdentity<S>;

// The local frame names the endpoint. There is no second target to keep in sync.
type Anchor<S extends symbol> = Point<{ readonly local: BodyId<S> }>;
interface Ends<S extends symbol> {
  readonly key: symbol;
  readonly a: Anchor<S>;
  readonly b: Anchor<S>;
  readonly contacts: boolean;
}

export interface Fasten<S extends symbol = symbol> extends Ends<S> {
  readonly kind: "fasten";
  /** B's orientation relative to A in counterclockwise radians. */
  readonly angle: number;
}

export interface Pin<S extends symbol = symbol> extends Ends<S> {
  readonly kind: "pin";
}

export type Attachment<S extends symbol = symbol> = Fasten<S> | Pin<S>;
export type Connection<S extends symbol = symbol> = Attachment<S> & {
  readonly id: ConnectionId<S>;
};

type Joints = ReadonlyMap<
  symbol,
  {
    readonly reading: Connection;
    readonly handle: number;
  }
>;

// Resolve against the accepted memberships, then change only the
// provisional world. No native joint wrapper survives this operation.
export type LinkChange = (world: R.World) => Connections;
export function uses({ a, b }: Ends<symbol>, id: BodyId) {
  return a.frame.local === id || b.frame.local === id;
}
function remove(handles: readonly number[]) {
  return (world: R.World) => {
    for (const handle of handles)
      world.removeImpulseJoint(world.getImpulseJoint(handle), true);
  };
}
export class Connections {
  constructor(private readonly joints: Joints = new Map()) {}

  readonly connection = (key: symbol) => this.joints.get(key)?.reading;

  opening(ids: ReadonlySet<ConnectionId>, retiring?: BodyId) {
    const remaining = new Map(this.joints);
    const handles: number[] = [];
    for (const { reading, handle } of this.joints.values()) {
      if (!ids.has(reading.id)) continue;
      if (retiring !== undefined && !uses(reading, retiring))
        throw RangeError("expected a connection endpoint");
      handles.push(handle);
      remaining.delete(reading.key);
    }
    if (handles.length !== ids.size) throw RangeError("inactive connection");
    const links = new Connections(remaining);
    if (retiring !== undefined) links.requireFree(retiring);
    return { links, finish: remove(handles) };
  }

  release(id: ConnectionId, retiring?: BodyId): LinkChange {
    const { links, finish } = this.opening(new Set([id]), retiring);
    return (world) => {
      finish(world);
      return links;
    };
  }

  requireFree(id: BodyId) {
    for (const { reading } of this.joints.values())
      if (uses(reading, id))
        throw RangeError("body required by a live connection");
  }

  // Each case reads only its own declaration. The native descriptor and
  // retained observation both use this one captured connection.
  fasten(
    edit: Fasten,
    bodies: Pick<Roster, "require">,
    joint: typeof R.JointData,
  ) {
    return this.#join(
      {
        ...this.#ends(edit),
        kind: "fasten",
        angle: finite(edit.angle),
      },
      bodies,
      joint,
    );
  }

  pin(edit: Pin, bodies: Pick<Roster, "require">, joint: typeof R.JointData) {
    return this.#join({ ...this.#ends(edit), kind: "pin" }, bodies, joint);
  }

  #ends(edit: Ends<symbol>) {
    const { key, contacts } = edit;
    if (typeof key !== "symbol" || this.joints.has(key))
      throw RangeError("missing or occupied connection key");
    if (typeof contacts !== "boolean")
      throw RangeError("expected pair contact policy");
    const a = anchor(edit.a);
    const b = anchor(edit.b);
    return { key, a, b, contacts, id: Symbol("connection") as ConnectionId };
  }

  #join(
    connection: Connection,
    bodies: Pick<Roster, "require">,
    joint: typeof R.JointData,
  ): LinkChange {
    const reading = Object.freeze(connection);
    const { key, a, b, contacts } = reading;
    const left = bodies.require(a.frame.local);
    const right = bodies.require(b.frame.local);
    if (left.handle === right.handle || !(left.dynamic || right.dynamic))
      throw RangeError("expected distinct bodies and a moving end");
    return (world) => {
      const first = world.getRigidBody(left.handle);
      const second = world.getRigidBody(right.handle);
      const link = world.createImpulseJoint(
        reading.kind === "fasten"
          ? joint.fixed(a, reading.angle, b, 0)
          : joint.revolute(a, b),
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
