import { finite } from "./native.js";
import { moment } from "./moment.js";
import { bodyArm, bodyPointVelocity, type CentredMotion } from "./body-mass.js";
import type { Connection, ConnectionId } from "./connection.js";
import {
  inUnit,
  type Interval,
  type Point,
  type Quantity,
  type Components,
} from "./description.js";
import {
  materialPoint,
  onMaterial,
  type LocalFrame,
} from "./physical-point.js";
import { worldPoint, type Velocity } from "./placement.js";
import type { BodyId, Roster } from "./roster.js";

const issued = Symbol.for("@promptctl/candymotion/part-departure");
const dispatched = Symbol.for("@promptctl/candymotion/dispatch");
const sender = Symbol.for("@promptctl/candymotion/departure-sender");
type Impulse = Components<Quantity<"N s">>;
export interface SignedImpulse extends Impulse {
  readonly angular: Quantity<"N m s">;
}
export interface DepartureReceipt {
  readonly [sender]: symbol;
  readonly ticket: Departure;
  readonly interval: Interval;
  readonly support: BodyId;
  readonly anchor: Point<LocalFrame<BodyId>>;
  readonly at: Point<"world">;
  readonly mark?: Point<symbol>;
  readonly velocity: Velocity;
  readonly reaction: "world" | "support";
  readonly partImpulse: SignedImpulse;
  readonly supportImpulse: SignedImpulse;
}
interface Members {
  readonly connection: (key: symbol) => Connection | undefined;
  readonly get: (id: symbol) => CentredMotion<BodyId> | undefined;
  readonly canReceive: (id: symbol) => boolean;
}

function ns(value: number): Quantity<"N s"> {
  return Object.freeze({ unit: "N s", value });
}

/** An issued request retains the live joint, not a sampled departure pose. */
export class Departure {
  readonly #issued = true;
  private get [issued]() {
    return this.#issued;
  }
  static is(value: object): value is Departure {
    return issued in value && !!value[issued];
  }
  readonly key: symbol;
  readonly joint: ConnectionId;
  readonly impulse: Impulse;
  constructor(
    link: Pick<Connection, "key" | "id">,
    readonly part: BodyId,
    kick?: Impulse,
  ) {
    this.key = link.key;
    this.joint = link.id;
    function component(q: Quantity<"N s">) {
      const n = inUnit("N s", q);
      finite(n);
      return ns(n);
    }
    this.impulse = Object.freeze(
      kick === undefined
        ? { x: ns(0), y: ns(0) }
        : { x: component(kick.x), y: component(kick.y) },
    );
    Object.freeze(this);
  }
}

// [LAW:single-enforcer] Only the waiter that cleared can retire its
// guard. Reusing a ticket does not grant another waiter its receipt.
export class Dispatch {
  readonly #id = Symbol();
  get [dispatched]() {
    return this.#id;
  }
  static is(value: object): value is Dispatch {
    return dispatched in value && typeof value[dispatched] === "symbol";
  }
  constructor(readonly ticket: Departure) {
    Object.freeze(this);
  }
  received(receipt: DepartureReceipt | undefined) {
    return receipt?.[sender] === this.#id ? receipt : undefined;
  }
}

export function endpoints(
  ticket: Departure,
  frame: Pick<Members, "connection" | "canReceive">,
) {
  const joint = frame.connection(ticket.key);
  if (!joint || joint.id !== ticket.joint || !frame.canReceive(ticket.part))
    return;
  const { a, b } = joint;
  return a.frame.local === ticket.part
    ? { part: a, support: b }
    : b.frame.local === ticket.part
      ? { part: b, support: a }
      : undefined;
}

// [LAW:one-source-of-truth] Both signs act at the departing point, even
// when a solved joint has a small separation between its local anchors.
export function opening(
  request: Dispatch,
  frame: Members,
  roster: Pick<Roster, "surface">,
) {
  const { ticket } = request;
  const pair = endpoints(ticket, frame);
  if (!pair)
    throw RangeError("expected a live departure joint and dynamic part");
  const { part: anchor, support } = pair;
  const material = materialPoint(anchor);
  if (material && !onMaterial(material, roster.surface(ticket.part)))
    throw RangeError("wrong departure material");
  const body = frame.get(ticket.part)!,
    mount = frame.get(support.frame.local)!;
  const at = worldPoint(body, anchor);
  const { x, y } = ticket.impulse;
  function signed(
    pose: CentredMotion<BodyId>,
    direction: number,
  ): SignedImpulse {
    const arm = bodyArm(pose, at);
    const value = direction * moment([{ arm, x: x.value, y: y.value }]);
    if (!Number.isFinite(value))
      throw RangeError("unrepresentable angular impulse");
    return Object.freeze({
      x: ns(direction * x.value),
      y: ns(direction * y.value),
      angular: Object.freeze({ unit: "N m s" as const, value }),
    });
  }
  return Object.freeze({
    [sender]: request[dispatched],
    ticket,
    support: mount.id,
    anchor,
    at,
    mark: material?.at,
    velocity: Object.freeze(bodyPointVelocity(body, anchor)),
    reaction: frame.canReceive(mount.id)
      ? ("support" as const)
      : ("world" as const),
    partImpulse: signed(body, 1),
    supportImpulse: signed(mount, -1),
  });
}

export function hasKick({
  partImpulse,
}: Pick<DepartureReceipt, "partImpulse">) {
  return !!(partImpulse.x.value || partImpulse.y.value);
}

export function openingLoads(release: ReturnType<typeof opening>) {
  if (!hasKick(release)) return [];
  const { at, partImpulse, supportImpulse, support, reaction, ticket } =
    release;
  const on = (id: BodyId, { x, y }: SignedImpulse) => ({
    target: { id, accepts: "N s" as const },
    at,
    x,
    y,
  });
  const loads = [on(ticket.part, partImpulse)];
  if (reaction === "support") loads.push(on(support, supportImpulse));
  return loads;
}

// [LAW:locality-or-seam] A pending request needs only its own verdict.
// Listing transfers and answering individual readers share one index.
export function receipts(delivered: Iterable<DepartureReceipt>) {
  const byTicket = new Map<Departure, DepartureReceipt>();
  for (const item of delivered) byTicket.set(item.ticket, item);
  return Object.freeze({
    size: byTicket.size,
    get: byTicket.get.bind(byTicket),
    [Symbol.iterator]: byTicket.values.bind(byTicket),
  });
}
