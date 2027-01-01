import type { Mutations } from "./recovery.js";
import type * as R from "@promptctl/rapier2d-compat";
import type { Point } from "./description.js";
import type { BodyId, Roster } from "./roster.js";
import { compare } from "./planar.js";
import { Separation, type Destination } from "./separation.js";
import { finite } from "./native.js";
import {
  capturePhysicalPoint,
  materialPoint,
  type LocalFrame,
} from "./physical-point.js";
import { sameRegion } from "./region.js";

declare const admitted: unique symbol;
export interface ConnectionIdentity<S extends symbol = symbol> {
  readonly [admitted]: S;
}
export type ConnectionId<S extends symbol = symbol> = symbol &
  ConnectionIdentity<S>;

// The local frame names the endpoint. There is no second target to keep in sync.
type Anchor<S extends symbol> = Point<LocalFrame<BodyId<S>>>;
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
export interface Follow<S extends symbol> extends Destination {
  readonly kind: "follow";
  readonly id: ConnectionId<S>;
}

type End<S extends symbol> = Anchor<S> & { readonly follows?: Destination };
export type Connection<S extends symbol = symbol> = (
  | Fasten<S>
  | (Pin<S> & { readonly a: End<S>; readonly b: End<S> })
) & { readonly id: ConnectionId<S> };

type Joints = ReadonlyMap<
  symbol,
  {
    readonly reading: Connection;
    readonly handle: number;
  }
>;

// Resolve against the accepted memberships, then change only the
// provisional world. No native joint wrapper survives this operation.
export type LinkChange = (change: Mutations) => Connections;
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
    return (change) => {
      change.islands(finish);
      return links;
    };
  }

  requireFree(id: BodyId) {
    for (const { reading } of this.joints.values())
      if (uses(reading, id))
        throw RangeError("body required by a live connection");
  }

  // Select a surviving material point before a proposed separation.
  // Its binding is to this pin and this carrier, never to a native handle.
  follow(edit: Follow<symbol>, bodies: Roster) {
    const { id, part } = edit;
    const split = Separation.require(edit.split);
    const { carrier, division } = split;
    const mount = [...this.joints.values()].find((e) => e.reading.id === id);
    if (
      !mount ||
      mount.reading.kind !== "pin" ||
      !uses(mount.reading, carrier) ||
      !bodies.canReceive(carrier, division.source)
    )
      throw RangeError("expected a pin on the source plate");
    const pin = mount.reading;
    const side = pin.a.frame.local === carrier ? "a" : "b";
    const follows = split.destination(part, edit.at);
    if (compare(bodies.onPlate(carrier, follows.at), pin[side]) !== 0)
      throw RangeError("pin and material point disagree");
    const previous = pin[side].follows;
    if (previous?.split === split && previous.part === part) return undefined;
    const end = Object.freeze({ ...pin[side], follows });
    const reading = Object.freeze({ ...pin, [side]: end });
    return new Connections(
      new Map(this.joints).set(pin.key, { ...mount, reading }),
    );
  }

  // Resolve every departing end before removing any body. A pin can
  // follow two plates in the same solve. Reuse the accepted joint ID.
  separating(splits: ReadonlyMap<BodyId, Separation>, source: Roster) {
    function resolve(p: End<symbol>) {
      const split = splits.get(p.frame.local);
      if (!split) return () => p;
      const follow = p.follows;
      // [LAW:one-source-of-truth] An explicit destination has already
      // checked the pin's material point. Infer ownership only when needed.
      const chosen = follow?.split === split ? follow : undefined;
      const mark = materialPoint(p);
      const plate = source.plate(split.carrier);
      const at =
        chosen?.at ??
        (mark &&
        plate &&
        mark.scale === plate.metresPerUnit &&
        sameRegion(mark.region, plate.region)
          ? mark.at
          : undefined);
      if (!at) throw RangeError("pin needs a surviving material point");
      const part = chosen?.part ?? split.owner(at);
      if (!part) throw RangeError("pin needs a surviving material point");
      const key = split.key(part);
      return (bodies: Roster) => {
        const id = bodies.member(key);
        if (!id) throw RangeError("missing successor");
        return anchor(bodies.onPlate(id, at));
      };
    }
    const handles: number[] = [];
    const pending: Array<(bodies: Roster) => Connection> = [];
    for (const { reading, handle } of this.joints.values()) {
      if (
        !splits.has(reading.a.frame.local) &&
        !splits.has(reading.b.frame.local)
      )
        continue;
      if (reading.kind !== "pin")
        throw RangeError("fixed connection requires body");
      const a = resolve(reading.a),
        b = resolve(reading.b);
      handles.push(handle);
      pending.push((bodies) => ({ ...reading, a: a(bodies), b: b(bodies) }));
    }
    if (!pending.length) return;
    const prior = this.joints;
    return {
      finish: remove(handles),
      rejoin(bodies: Roster, joint: typeof R.JointData, changes: Mutations) {
        // One replacement of the roster, including every remapped end.
        const updated = new Map(prior);
        for (const pin of pending) {
          const next = pin(bodies);
          updated.set(next.key, admit(next, bodies, joint)(changes));
        }
        return new Connections(updated);
      },
    };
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
    const install = admit(connection, bodies, joint);
    return (changes) =>
      new Connections(
        new Map(this.joints).set(connection.key, install(changes)),
      );
  }
}

function admit(
  connection: Connection,
  bodies: Pick<Roster, "require">,
  joint: typeof R.JointData,
) {
  const reading = Object.freeze(connection);
  const { a, b } = reading;
  const left = bodies.require(a.frame.local);
  const right = bodies.require(b.frame.local);
  if (left.handle === right.handle || !(left.dynamic || right.dynamic))
    throw RangeError("expected distinct bodies and a moving end");
  const add = attach(reading, left.handle, right.handle, left.dynamic, joint);
  return (change: Mutations) => {
    // A fixed anchor has no island of its own to join. Its wake
    // request survives a snapshot without a second native admission.
    const apply = left.dynamic && right.dynamic ? change.islands : change.local;
    const handle = apply(add);
    return { reading, handle };
  };
}
function attach(
  reading: Connection,
  left: number,
  right: number,
  leftMoves: boolean,
  joint: typeof R.JointData,
) {
  const { a, b, contacts } = reading;
  const spec =
    reading.kind === "fasten"
      ? joint.fixed(a, reading.angle, b, 0)
      : joint.revolute(a, b);
  return (world: R.World) => {
    const first = world.getRigidBody(left),
      second = world.getRigidBody(right);
    const link = world.createImpulseJoint(spec, first, second, true);
    if (!contacts) {
      link.setContactsEnabled(false);
      // The fork otherwise retains solver contacts cached before this joint.
      const collider = (leftMoves ? first : second).collider(0);
      collider.setTranslationWrtParent(collider.translationWrtParent()!);
    }
    return link.handle;
  };
}
function anchor(point: Anchor<symbol>) {
  const at = capturePhysicalPoint(point);
  finite(at.x);
  finite(at.y);
  Object.freeze(at.frame);
  return Object.freeze(at);
}
