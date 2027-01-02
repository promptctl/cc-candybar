import {
  contactEvents,
  forgetContacts,
  records,
  quiet,
  reactions,
  unarmed,
  type Contact,
  type PendingContacts,
} from "./contacts.js";
import { noImpacts, type Impact } from "./impact.js";
import {
  combine,
  command,
  moveForceCentre,
  type Strike,
  type AssemblyInput,
  type PointCommand,
  Actuation,
  type AnyActuation,
  type Loads,
  type Forces,
} from "./point-load.js";
import {
  type Connection,
  type ConnectionId,
  type LinkChange,
  Connections,
  type Attachment,
  type Follow,
} from "./connection.js";
import {
  Dispatch,
  hasKick,
  opening,
  openingLoads,
  receipts,
} from "./departure.js";
import { ownedOutput } from "./owned-output.js";
import { Roster, type BodyId, type Plate, type Profile } from "./roster.js";
import { plateCollider, fixedProfile } from "./profile.js";
import type { Separation } from "./separation.js";
import { Division } from "./division.js";
import { plateOf, PlateStock } from "./plate-stock.js";
import type { CutEdge } from "./cut.js";
import { centroid, type Region } from "./region.js";
import { plateFrame } from "./placement.js";
import {
  collected,
  parcelOf,
  type MassProperties,
  type MassReading,
} from "./body-mass.js";
import {
  Reception,
  captureReception,
  approach,
  axisAlignedTranslation,
  type ReceptionResult,
} from "./reception.js";
import { halfExtents, type BoxDimensions, type BoxShape } from "./box.js";
import { finite, positive, inertial } from "./native.js";
import { whole } from "./output.js";
import { exchange, type Evolution } from "./evolution.js";
import { useReceiver, type TimedEdit } from "./declaration.js";
import type { Interval, Receiver, Step } from "./description.js";
import { computedInput, externalInput, inputRoute } from "./access.js";
import {
  departingStock,
  StockDeparture,
  type StockOffer,
} from "./stock-departure.js";
import { throughViews } from "./contribution.js";
import type {
  ComputedReceiving,
  Local,
  Reading,
  Lifetime,
  Events,
  Receiving,
  Location,
  Reference,
} from "./access.js";

import {
  recoverable,
  InvalidState,
  mutations,
  type Mutations,
  type Branch,
  type Program,
} from "./recovery.js";
import type * as R from "@promptctl/rapier2d-compat";

type Native = Pick<typeof R, "World" | "RigidBodyDesc" | "ColliderDesc">;

export interface Box extends BoxDimensions {
  readonly id: symbol;
  readonly x: number;
  readonly y: number;
  readonly motion:
    | { readonly kind: "fixed" }
    | {
        readonly kind: "dynamic";
        readonly density: number;
        readonly vx?: number;
        readonly vy?: number;
        readonly spin?: number;
      };
}
export interface Scene {
  readonly gravity: { readonly x: number; readonly y: number };
  readonly bodies: readonly Box[];
}

type Fork = Native &
  Parameters<typeof fixedProfile>[0] &
  Pick<typeof R, "EventQueue" | "ActiveEvents" | "JointData" | "ConvexPolygon">;
interface InertialMotion {
  readonly kind: "dynamic with mass";
  readonly massProperties: MassProperties;
  readonly vx?: number;
  readonly vy?: number;
  readonly spin?: number;
}
type BodyMotion = Box["motion"] | InertialMotion;
type BodyPlacement = Pick<Box, "id" | "x" | "y"> & {
  readonly angle?: number;
  readonly sensor?: boolean;
  readonly friction?: number;
  readonly restitution?: number;
};
export type Body = BodyPlacement & {
  readonly motion: Box["motion"];
  readonly shape:
    | BoxShape
    | {
        readonly kind: "plate";
        readonly region: Region<symbol>;
        readonly metresPerUnit: number;
      };
};
// [LAW:types-are-the-program] A stock requires density. Existing authors
// may still mount any ordinary body as either fixed or dynamic.
export type PartitionedPlate = BodyPlacement & {
  readonly motion: Extract<Box["motion"], { kind: "dynamic" }>;
  readonly shape: {
    readonly kind: "partition";
    readonly division: Division;
    readonly metresPerUnit: number;
  };
};
export type InertialBox = BodyPlacement & {
  readonly shape: BoxShape;
  readonly motion: InertialMotion;
};
type AssemblyBody = Body | PartitionedPlate;
type MechanicalBody = AssemblyBody | InertialBox;
export type BodyEdit<S extends symbol = symbol> =
  | Attachment<S>
  | Follow<S>
  | { readonly kind: "release"; readonly id: ConnectionId<S> }
  | {
      readonly kind: "release and remove";
      readonly connection: ConnectionId<S>;
      readonly id: BodyId<S>;
    }
  | { readonly kind: "rotate"; readonly id: BodyId<S>; readonly angle: number }
  | { readonly kind: "remove"; readonly id: BodyId<S> }
  | { readonly kind: "add"; readonly body: AssemblyBody }
  | {
      readonly kind: "replace";
      readonly id: BodyId<S>;
      readonly body: AssemblyBody;
    };
export interface Assembly<S extends symbol = symbol> {
  readonly solver?: S;
  readonly solverIterations?: number;
  readonly gravity: Scene["gravity"];
  readonly bodies: readonly AssemblyBody[];
}
export interface ReceptionAssembly<S extends symbol = symbol> extends Omit<
  Assembly<S>,
  "bodies"
> {
  readonly bodies: readonly MechanicalBody[];
}
function measured(n: number) {
  if (!Number.isFinite(n)) throw new InvalidState("non-finite native state");
  return n;
}
function velocity(body: R.RigidBody) {
  const v = body.linvel();
  return {
    vx: measured(v.x),
    vy: measured(v.y),
    spin: measured(body.angvel()),
  };
}
function measureMass<I extends symbol>(
  id: I,
  body: R.RigidBody,
): MassReading<I> {
  const { x, y } = body.localCom();
  const mass = measured(body.mass());
  const inertia = measured(body.principalInertia());
  inertial(mass);
  inertial(inertia);
  return Object.freeze({
    mass,
    inertia,
    centre: Object.freeze({
      frame: Object.freeze({ local: id }),
      x: measured(x),
      y: measured(y),
    }),
  });
}
function sample<I extends symbol>(
  id: I,
  body: R.RigidBody,
  mass?: MassReading<I>,
) {
  const { x, y } = body.translation();

  return Object.freeze({
    id,
    x: measured(x),
    y: measured(y),
    angle: measured(body.rotation()),
    ...velocity(body),
    sleeping: body.isSleeping(),
    mass,
  });
}
export type Pose<I extends symbol = symbol> = ReturnType<typeof sample<I>>;
// A fracture belongs to the accepted solve, and survives edits at that tick.
export const fractureAt = Symbol.for("@promptctl/candymotion/fracture-at");
const fractureEligible = Symbol.for("@promptctl/candymotion/fracture-eligible");
export interface FractureRecord {
  readonly split: Separation;
  readonly carrier: Pose;
  readonly metresPerUnit: number;
  readonly tick: number;
}
const noFractures: ReadonlyMap<symbol, FractureRecord> = new Map();
export interface Frame<S extends symbol = symbol> {
  readonly member: (description: symbol) => BodyId<S> | undefined;
  readonly get: (id: symbol) => Pose<BodyId<S>> | undefined;
}

// A consequence may submit to a freshly admitted child before its roster
// is published. Resolve both identity and the material from that frame.
export const surfaceOf = Symbol("body surface");
const receptionBody = Symbol("reception body");
const requireUnattached = Symbol.for("@promptctl/candymotion/unattached-body");
const received = Symbol("reception result");
const loadView = Symbol.for("@promptctl/candymotion/assembly-load-view");
interface ReceptionBody {
  readonly handle: number;
  readonly shape: BoxShape;
}
interface Received {
  readonly request: Reception;
  readonly result: ReceptionResult;
}
export interface AssemblyFrame<S extends symbol = symbol> extends Frame<S> {
  /** Resolve a division's part to its original, still-live admission. */
  readonly successor: (split: Separation, key: symbol) => BodyId<S> | undefined;
  readonly [fractureAt]: (id: symbol) => FractureRecord | undefined;
  readonly [fractureEligible]: (id: BodyId) => boolean;
  readonly [surfaceOf]: Roster["surface"];
  readonly [plateOf]: (id: BodyId) => Plate | undefined;
  readonly [receptionBody]: (id: BodyId) => ReceptionBody | undefined;
  readonly [requireUnattached]: (id: BodyId) => void;
  readonly [received]?: Received;
  readonly [departingStock]: (
    request: StockDeparture,
  ) => StockOffer | undefined;
  readonly reception: (request: Reception) => ReceptionResult<S> | undefined;
  readonly canReceive: (id: symbol, source?: Region<symbol>) => boolean;
  readonly canSeparate: Roster["canSeparate"];
  readonly participated: (id: symbol) => boolean;
  readonly connection: (key: symbol) => Connection<S> | undefined;
  readonly contacts: readonly Contact[];
  readonly impacts: readonly Impact[];
  readonly openings: typeof noOpenings;
  readonly applied: (actuation: AnyActuation) => boolean;
}

export function fractureCarrier(frame: AssemblyFrame, id: BodyId) {
  return frame[fractureEligible](id);
}

// [LAW:single-enforcer] The load view and the direct inbox are distinct
// capabilities even when reception and stock share the same native owner.
export function useAssemblyLoad<W extends symbol>(
  draft: Pick<TimedEdit<W>, typeof useReceiver>,
  state: Reading<W, AssemblyFrame>,
  port: Receiving<W, AssemblyInput>,
) {
  draft[useReceiver](state, port);
  const route = inputRoute(port);
  // The receiver checks whether its own raw inbox accepts submissions.
  if (route && !(route.kind === "external" && route.purpose === loadView))
    throw RangeError("expected an assembly load receiver");
}

interface Configuration {
  readonly bodies: Roster;
  readonly links: Connections;
  readonly moving: Map<symbol, Pose<BodyId>>;
  readonly still: Map<symbol, Pose<BodyId>>;
  readonly fractures: ReadonlyMap<symbol, FractureRecord>;
  pendingContacts: PendingContacts;
}
const noOpenings = receipts([]);
interface Observation {
  readonly openings?: typeof noOpenings;
  readonly contacts?: readonly Contact[];
  readonly impacts?: readonly Impact[];
  readonly applied?: ReadonlySet<AnyActuation>;
  readonly participants?: Roster;
  readonly reception?: Received;
  readonly stock?: ReadonlyMap<StockDeparture, StockOffer>;
}
function poseOf({ moving, still }: Configuration, id: symbol) {
  return moving.get(id) ?? still.get(id);
}
const noActuation = () => false;
function frame(
  state: Configuration,
  {
    contacts = quiet,
    impacts = noImpacts,
    applied,
    participants,
    openings = noOpenings,
    reception,
    stock,
  }: Observation = {},
) {
  const { moving, still, bodies, links } = state;
  const value: AssemblyFrame = Object.freeze({
    member: bodies.member,
    successor: (split: Separation, key: symbol) => {
      const identity = split?.identity;
      return typeof identity === "symbol"
        ? bodies.successor(identity, key)
        : undefined;
    },
    [fractureAt]: (id: symbol) => state.fractures.get(id),
    [surfaceOf]: bodies.surface,
    [plateOf]: bodies.plate,
    [fractureEligible]: (id: BodyId) =>
      !!bodies.plate(id) && bodies.canReceive(id),
    [receptionBody]: (id: BodyId) => {
      const body = bodies.get(id);
      if (!body?.dynamic || body.profile?.kind !== "box") return undefined;
      return { handle: body.handle, shape: body.profile };
    },
    [requireUnattached]: (id: BodyId) => links.requireFree(id),
    [received]: reception,
    [departingStock]: (request: StockDeparture) => stock?.get(request),
    reception: (request: Reception) =>
      reception?.request === request ? reception.result : undefined,
    canReceive: bodies.canReceive,
    canSeparate: bodies.canSeparate,
    participated: participants?.has ?? noActuation,
    connection: links.connection,
    contacts,
    impacts,
    openings,
    applied: applied?.has.bind(applied) ?? noActuation,
    get: (id: symbol) => poseOf(state, id),
  });
  return {
    moving,
    still,
    bodies,
    links,
    fractures: state.fractures,
    pendingContacts: state.pendingContacts,
    value,
  };
}

// A finite vector can still produce infinite squared speed in Rapier's
// velocity limiting. A range refusal can be retried with a balanced batch.
function speedRange(x: number, y: number, spin: number) {
  finite(x * x + y * y);
  finite(spin * spin);
}

const empty: Loads = { impulses: [], forces: [] };

// [LAW:one-type-per-behavior] Start impulses have one application per
// accepted interval. Only forces can enter a private native step.
function startMotion(program: Program<Forces>, impulses: Loads["impulses"]) {
  if (!impulses.length) return;
  program.local((world) => {
    for (const impulse of impulses) {
      const body = world.getRigidBody(impulse.handle);
      body.applyImpulse(impulse, true);
      body.applyTorqueImpulse(impulse.moment, true);
      const { vx, vy, spin } = velocity(body);
      speedRange(vx, vy, spin);
    }
  });
}

function integrate(world: R.World, forces: Forces, events?: R.EventQueue) {
  for (const force of forces) {
    const body = world.getRigidBody(force.handle);
    const { vx, vy, spin } = velocity(body);
    speedRange(vx, vy, spin);
    const dt = world.timestep;
    const inverse = body.invMass();
    const dx = finite(force.x * inverse) * dt;
    const dy = finite(force.y * inverse) * dt;
    const turn = finite(force.moment * body.invPrincipalInertia()) * dt;
    speedRange(dx, dy, turn);
    speedRange(vx + dx, vy + dy, spin + turn);
    body.addForce(force, true);
    body.addTorque(force.moment, true);
  }
  world.step(events);
  // Rapier retains applied forces and torques until they are cleared.
  // Replay must see the same one-interval lifetime as the live step.
  for (const { handle } of forces) {
    const body = world.getRigidBody(handle);
    body.resetForces(false);
    body.resetTorques(false);
  }
}

function cuboid(rapier: Native, box: BoxDimensions, motion: BodyMotion) {
  const [halfWidth, halfHeight] = halfExtents(box);
  const collider = rapier.ColliderDesc.cuboid(
    positive(halfWidth),
    positive(halfHeight),
  );
  if (motion.kind === "dynamic") collider.setDensity(positive(motion.density));
  if (motion.kind === "dynamic with mass") collider.setDensity(0);
  return {
    collider,
    profile: Object.freeze({ kind: "box", halfWidth, halfHeight } as const),
  };
}

// Membership edits use a private native copy. Ordinary steps share the
// accepted roster and only visit moving or newly awakened members.
function populate(
  rapier: Pick<Native, "RigidBodyDesc">,
  changes: Mutations,
  prior?: Configuration,
  links = prior?.links ?? new Connections(),
) {
  const bodies = new Roster(prior?.bodies);
  const current: Configuration = {
    moving: new Map(prior?.moving),
    still: new Map(prior?.still),
    bodies,
    links,
    fractures: prior?.fractures ?? noFractures,
    pendingContacts: prior?.pendingContacts ?? unarmed,
  };
  return {
    current,
    remove(id: symbol) {
      changes.local(removeBody(bodies.remove(id)));
      current.pendingContacts = forgetContacts(current.pendingContacts, id);
      current.moving.delete(id);
      current.still.delete(id);
    },
    add(
      spec: Pick<Box, "id" | "x" | "y"> & { readonly motion: BodyMotion },
      angle: number,
      shape: R.ColliderDesc,
      profile?: Profile,
      split?: symbol,
    ) {
      const { id: key, x, y, motion } = spec;
      const desc =
        motion.kind === "fixed"
          ? rapier.RigidBodyDesc.fixed()
          : rapier.RigidBodyDesc.dynamic()
              .setLinvel(finite(motion.vx ?? 0), finite(motion.vy ?? 0))
              .setAngvel(finite(motion.spin ?? 0));
      desc.setTranslation(finite(x), finite(y)).setRotation(finite(angle));
      const authored =
        motion.kind === "dynamic with mass"
          ? nativeMass(motion.massProperties, { x: 0, y: 0 })
          : undefined;
      const body = changes.local(addBody(desc, shape, authored));
      const dynamic = motion.kind !== "fixed";
      const live = bodies.add({
        key,
        handle: body.handle,
        dynamic,
        profile,
        split,
      });
      const poses = dynamic ? current.moving : current.still;
      poses.set(
        live,
        sample(live, body, dynamic ? measureMass(live, body) : undefined),
      );
    },
  };
}

type AssemblyState = ReturnType<typeof frame>;
type Initialization = (changes: Mutations) => Configuration;
function nativeMass(
  { mass, inertia }: MassProperties,
  centre: { readonly x: number; readonly y: number },
) {
  return {
    mass: inertial(mass),
    inertia: inertial(inertia),
    centre: { x: finite(centre.x), y: finite(centre.y) },
  };
}

// [LAW:single-enforcer] The zero-density collider remains the shape
// witness. Both authored and reassigned inertia are ready to read after
// this same native operation.
function installMass(
  body: R.RigidBody,
  mass: ReturnType<typeof nativeMass>,
  wakes: boolean,
) {
  body.setAdditionalMassProperties(mass.mass, mass.centre, mass.inertia, wakes);
  body.recomputeMassPropertiesFromColliders();
}
function addBody(
  desc: R.RigidBodyDesc,
  shape: R.ColliderDesc,
  authored?: ReturnType<typeof nativeMass>,
) {
  return (world: R.World) => {
    const body = world.createRigidBody(desc);
    world.createCollider(shape, body);
    if (authored) installMass(body, authored, false);
    return body;
  };
}
function removeBody(handle: number) {
  return (world: R.World) => world.removeRigidBody(world.getRigidBody(handle));
}
function turnBody(handle: number, angle: number) {
  return (world: R.World) =>
    world.getRigidBody(handle).setRotation(angle, true);
}

// The initial world and every accepted branch use the same replay law.
// A membership change needs only a private world and the prior snapshot.
function own(
  rapier: Pick<Native, "World">,
  branch: Branch,
  initialize: Initialization,
) {
  try {
    const current = frame(initialize(mutations(branch)));
    return {
      current,
      simulation: recoverable(rapier.World, branch, integrate),
    };
  } catch (error) {
    branch.world.free();
    throw error;
  }
}
type Engine = ReturnType<typeof own>;

function create(
  rapier: Native,
  { x, y }: Scene["gravity"],
  configure: (draft: ReturnType<typeof populate>, world: R.World) => void,
) {
  const world = new rapier.World({ x: finite(x), y: finite(y) });
  return own(rapier, { world }, (changes) => {
    const draft = populate(rapier, changes);
    configure(draft, world);
    return draft.current;
  });
}
type ContactMaterial = Pick<Plate, "sensor" | "restitution" | "friction">;
function configured(
  rapier: Pick<Fork, "ActiveEvents">,
  desc: R.ColliderDesc,
  { sensor, friction, restitution }: ContactMaterial,
) {
  desc
    .setSensor(sensor)
    .setActiveEvents(
      rapier.ActiveEvents.COLLISION_EVENTS |
        rapier.ActiveEvents.CONTACT_FORCE_EVENTS,
    )
    .setContactForceEventThreshold(0);
  if (friction !== undefined) desc.setFriction(nonnegative(friction));
  if (restitution !== undefined) desc.setRestitution(nonnegative(restitution));
  return desc;
}

function dynamicPlate(
  rapier: Fork,
  material: Omit<Plate, "rim">,
  seams: ReadonlyArray<CutEdge<symbol>> = [],
) {
  const { region, metresPerUnit, density } = material;
  const { collider, rim } = plateCollider(
    rapier,
    region,
    { metresPerUnit, kilogramsPerSquareMetre: density },
    seams,
  );
  const plate: Plate = { ...material, rim };
  return { desc: configured(rapier, collider, plate), plate };
}

function insert(
  rapier: Fork,
  draft: ReturnType<typeof populate>,
  body: MechanicalBody,
  id = body.id,
) {
  const {
    x,
    y,
    angle = 0,
    motion,
    shape,
    friction,
    restitution,
    sensor = false,
  } = body;
  const surface = { friction, restitution, sensor };
  const spec = { id, x, y, motion };
  if (shape.kind === "box") {
    const { collider, profile } = cuboid(rapier, shape, motion);
    return draft.add(
      spec,
      angle,
      configured(rapier, collider, surface),
      profile,
    );
  }
  if (shape.kind !== "plate" && shape.kind !== "partition")
    throw Error("unsupported shape");
  const { metresPerUnit } = shape;
  const pattern =
    shape.kind === "partition" ? Division.require(shape.division) : undefined;
  const region = shape.kind === "plate" ? shape.region : pattern!.source;
  if (motion.kind === "dynamic with mass")
    throw RangeError("a divided plate needs a material density");
  if (motion.kind === "fixed") {
    if (pattern) throw RangeError("expected a dynamic partition");
    const { shape: native, rim } = fixedProfile(rapier, region, metresPerUnit);
    const desc = new rapier.ColliderDesc(native);
    return draft.add(spec, angle, configured(rapier, desc, surface), {
      kind: "fixed plate",
      plate: { region, metresPerUnit, rim },
    });
  }
  const { desc, plate } = dynamicPlate(rapier, {
    ...surface,
    region,
    metresPerUnit,
    density: motion.density,
    assignment:
      pattern &&
      Object.freeze({
        kind: "support",
        stock: new PlateStock(id, pattern),
        material: Division.support(pattern),
      }),
  });
  draft.add(spec, angle, desc, { kind: "plate", plate });
}

// A carrier's geometry and material cannot change under the same live
// identity. Compile the fixed part of the handoff before queuing a direct
// command. Only the solved pose and velocity are still unknown.
function replacement(rapier: Fork, split: Separation, source: Plate) {
  const carrier = plateFrame(source.region, source.metresPerUnit);
  const children = Array.from(
    split.successors(),
    ({ key, region, newEdges, assignment }) => {
      const { desc, plate } = dynamicPlate(
        rapier,
        { ...source, region, assignment },
        newEdges,
      );
      return {
        key,
        plate,
        centre: centroid(region),
        desc,
      };
    },
  );
  return (draft: ReturnType<typeof populate>, pose: Pose) => {
    draft.remove(split.carrier);
    for (const { key, plate, centre, desc } of children) {
      const { x, y, angle, vx, vy, spin } = carrier.motion(centre, pose);
      draft.add(
        {
          id: key,
          x,
          y,
          motion: { kind: "dynamic", density: plate.density, vx, vy, spin },
        },
        angle,
        desc,
        { kind: "plate", plate },
        split.identity,
      );
    }
  };
}
function nonnegative(n: number) {
  if (n < 0) throw RangeError("negative contact coefficient");
  return finite(n);
}

// Resolve the request before touching live native state. Even taking
// a snapshot can trap. Pose changes preserve the entire membership.
function amend(
  rapier: Fork,
  base: AssemblyState,
  edit: BodyEdit,
): Initialization | Connections | undefined {
  const { bodies, links } = base;
  const { kind } = edit;
  function relink(apply: LinkChange): Initialization {
    return (changes) => ({
      moving: base.moving,
      still: base.still,
      bodies,
      links: apply(changes),
      fractures: base.fractures,
      pendingContacts: base.pendingContacts,
    });
  }
  if (kind === "follow") return links.follow(edit, bodies);
  if (kind === "fasten")
    return relink(links.fasten(edit, bodies, rapier.JointData));
  if (kind === "pin") return relink(links.pin(edit, bodies, rapier.JointData));
  if (kind === "release") return relink(links.release(edit.id));
  if (kind === "rotate") {
    const { id } = edit;
    const { handle } = bodies.require(id);
    const angle = finite(edit.angle);
    if (angle === base.value.get(id)!.angle) return undefined;
    return (changes) => {
      changes.local(turnBody(handle, angle));
      return readPoses(base, changes.world, [id], new Map(base.moving));
    };
  }
  function reshape(
    change: (draft: ReturnType<typeof populate>) => void,
    release?: LinkChange,
  ): Initialization {
    return (changes) => {
      const draft = populate(rapier, changes, base, release?.(changes));
      change(draft);
      return draft.current;
    };
  }
  function place(body: AssemblyBody, removed?: BodyId) {
    const key = body.id;
    const occupant = bodies.member(key);
    if (typeof key !== "symbol" || (occupant && occupant !== removed))
      throw RangeError("missing or occupied body key");
    return reshape((draft) => {
      if (removed) draft.remove(removed);
      insert(rapier, draft, body, key);
    });
  }
  if (kind === "add") return place(edit.body);
  if (kind !== "remove" && kind !== "release and remove" && kind !== "replace")
    throw RangeError("unknown body edit");
  const { id } = edit;
  bodies.require(id);
  if (kind === "release and remove")
    return reshape(
      (draft) => draft.remove(id),
      links.release(edit.connection, id),
    );
  links.requireFree(id);
  return kind === "replace"
    ? place(edit.body, id)
    : reshape((draft) => draft.remove(id));
}

// A consequence belongs to the result of the solve. Decide which
// identities can leave before the native removal cascades to their joints.
function consequence(
  rapier: Fork,
  current: AssemblyState,
  input: ReturnType<typeof combine>,
  tick: number,
  prepare: (
    split: Separation,
    frame: AssemblyFrame,
  ) => ReturnType<typeof replacement>,
) {
  const opening = input.releases && current.links.opening(input.releases);
  const remaining = opening?.links ?? current.links;
  const splits = input.splits;
  const pins = splits && remaining.separating(splits, current.bodies);

  const replacements =
    splits &&
    Array.from(current.bodies.ordered(splits), ([id, split]) => {
      const plate = current.value[plateOf](id);
      if (!plate) throw RangeError("expected a live plate");
      return {
        id,
        split,
        metresPerUnit: plate.metresPerUnit,
        apply: prepare(split, current.value),
      };
    });
  return (changes: Mutations, evolved: Configuration) => {
    if (opening) changes.islands(opening.finish);
    if (!replacements) return { ...evolved, links: remaining };
    if (pins) changes.islands(pins.finish);
    const draft = populate(rapier, changes, evolved, remaining);
    const fractures = new Map<symbol, FractureRecord>();
    for (const { id, split, metresPerUnit, apply } of replacements) {
      const carrier = poseOf(evolved, id);
      if (!carrier) throw Error("missing solved fracture carrier");
      apply(draft, carrier);
      fractures.set(id, Object.freeze({ split, carrier, metresPerUnit, tick }));
    }
    if (pins)
      return {
        ...draft.current,
        fractures,
        links: pins.rejoin(draft.current.bodies, rapier.JointData, changes),
      };
    return { ...draft.current, fractures };
  };
}

function seconds(step: Step) {
  return positive(step.value / 1000);
}

// Include both sides of a sleep transition. A just-slept body can already
// have left Rapier's active list, and a collision can awaken a new one.
function observe(
  current: Configuration,
  world: R.World,
  pushes: Loads,
  participants = current.bodies,
) {
  const { bodies } = current;
  const changed = new Set<BodyId>();
  for (const { id } of current.moving.values()) changed.add(id);
  for (const loads of [pushes.impulses, pushes.forces])
    for (const { handle } of loads) {
      const id = participants.identity(handle);
      if (bodies.has(id)) changed.add(id);
    }
  world.forEachActiveRigidBody((body) =>
    changed.add(bodies.identity(body.handle)),
  );
  return readPoses(current, world, changed, new Map());
}

function readPoses(
  current: Configuration,
  world: R.World,
  changed: Iterable<BodyId>,
  moving: Map<symbol, Pose<BodyId>>,
) {
  let still = current.still;
  for (const id of changed) {
    const { handle, dynamic } = current.bodies.require(id);
    const pose = sample(
      id,
      world.getRigidBody(handle),
      poseOf(current, id)?.mass,
    );
    const active = dynamic && !pose.sleeping;
    if (!active || still.has(id)) {
      if (still === current.still) still = new Map(still);
      if (!active) still.set(id, pose);
      else still.delete(id);
    }
    if (active) moving.set(id, pose);
    else moving.delete(id);
  }
  return {
    moving,
    still,
    bodies: current.bodies,
    links: current.links,
    fractures: current.fractures,
    pendingContacts: current.pendingContacts,
  };
}

type AssemblyCommand = AssemblyInput | Reception | StockDeparture;
type Batch = ReturnType<typeof combine> & {
  readonly openings?: ReadonlyMap<ConnectionId, ReturnType<typeof opening>>;
  readonly reception?: ReturnType<typeof prepareReception>;
  readonly departures?: ReadonlyMap<BodyId, StockDeparture>;
};

export function stockDonor(current: AssemblyFrame, id: BodyId) {
  const pose = current.get(id);
  if (!pose?.mass || !current.canReceive(id))
    throw RangeError("expected live dynamic stock");
  current[requireUnattached](id);
  return pose;
}

function prepareReception(request: Reception, current: AssemblyFrame) {
  const { action } = request;
  if (action.kind === "latch") {
    if (current.connection(action.key))
      throw RangeError("occupied reception connection key");
  } else current[requireUnattached](request.parcel);
  function select(id: BodyId) {
    const body = current[receptionBody](id);
    const pose = current.get(id);
    if (!body || !pose?.mass || !axisAlignedTranslation(pose))
      throw RangeError("expected a live translating box");
    return { id, ...body, mass: pose.mass };
  }
  const a = select(request.parcel);
  const b = select(request.pickup);
  if (action.kind === "collect") {
    inertial(a.mass.mass + b.mass.mass);
    inertial(a.mass.inertia + b.mass.inertia);
  }
  return { request, a, b };
}

type End = ReturnType<typeof prepareReception>["a"];
type Approach = NonNullable<ReturnType<typeof approach>>;
type ReceivedChange = Extract<
  ReceptionResult,
  { kind: "latched" | "collected" | "exited" }
>;
type ActualMeeting = Extract<
  ReturnType<Approach["check"]>,
  { kind: "meeting" }
>;

function forecastReception(
  first: R.RigidBody,
  second: R.RigidBody,
  a: { pose: Pose<BodyId>; shape: BoxShape },
  b: { pose: Pose<BodyId>; shape: BoxShape },
  step: Step,
) {
  const declared = approach(a, b, step);
  if (declared) return declared;
  // The native closed endpoint uses float32 time and geometry. A native
  // cast may admit that precise boundary where binary64 pose arithmetic
  // falls just after it. Obtain local points from the admitted direction,
  // and still require actual agreement after the native step.
  const whole = seconds(step);
  const later = approach(a, b, {
    unit: "simulation ms",
    value: Number.MAX_VALUE,
  });
  if (!later) return;
  const left = first.collider(0).shape;
  const right = second.collider(0).shape;
  const hit = left.castShape(
    first.translation(),
    a.pose.angle,
    first.linvel(),
    right,
    second.translation(),
    b.pose.angle,
    second.linvel(),
    0,
    whole,
    true,
  );
  if (hit?.time_of_impact !== whole) return undefined;
  return {
    time: step,
    check: (left: Pose<BodyId>, right: Pose<BodyId>) =>
      later.check(left, right, step),
  };
}

function reweight(handle: number, change: ReturnType<typeof collected>) {
  const mass = nativeMass(change, change.centre);
  const velocity = {
    x: finite(change.velocity.x),
    y: finite(change.velocity.y),
  };
  const spin = finite(change.spin);
  speedRange(velocity.x, velocity.y, spin);
  return (world: R.World) => {
    const receiver = world.getRigidBody(handle);
    receiver.collider(0).setDensity(0);
    installMass(receiver, mass, true);
    receiver.setLinvel(velocity, true);
    receiver.setAngvel(spin, true);
    return receiver;
  };
}

function receptionChange(
  rapier: Fork,
  request: Reception,
  pickup: End,
  a: Pose<BodyId>,
  b: Pose<BodyId>,
  { witness, angle }: ActualMeeting,
  steps: readonly Step[],
) {
  const { action } = request;
  type Change = (
    changes: Mutations,
    state: Configuration,
  ) => { configuration: Configuration; result: ReceivedChange };
  if (action.kind === "latch") {
    const { key, contacts } = action;
    const latch: Change = (changes, state) => {
      const connect = state.links.fasten(
        { kind: "fasten", key, contacts, a: witness.a, b: witness.b, angle },
        state.bodies,
        rapier.JointData,
      );
      const links = connect(changes);
      return {
        configuration: { ...state, links },
        result: {
          kind: "latched",
          witness,
          steps,
          connection: links.connection(key)!,
        },
      };
    };
    return latch;
  }
  const donor = parcelOf(a);
  const installMass =
    action.kind === "collect"
      ? reweight(pickup.handle, collected(a, b))
      : undefined;
  const dispense: Change = (changes, state) => {
    const draft = populate(rapier, changes, state);
    draft.remove(a.id);
    if (!installMass)
      return {
        configuration: draft.current,
        result: { kind: "exited", witness, steps, donor },
      };
    const body = changes.local(installMass);
    const received = measureMass(b.id, body);
    draft.current.still.delete(b.id);
    draft.current.moving.set(b.id, sample(b.id, body, received));
    return {
      configuration: draft.current,
      result: { kind: "collected", witness, steps, donor, received },
    };
  };
  return dispense;
}

function remainingForces(
  forces: Forces,
  parcel: End,
  pickup: End,
  result: ReceivedChange,
): Forces {
  if (result.kind === "latched") return forces;
  const remaining = forces.filter(({ handle }) => handle !== parcel.handle);
  if (result.kind === "exited") return remaining;
  const start = pickup.mass.centre;
  const end = result.received.centre;
  // A verified reception is aligned, so the local centre displacement
  // is also the displacement in the force's sampled world axes.
  return remaining.map((force) =>
    force.handle === pickup.handle
      ? moveForceCentre(force, end.x - start.x, end.y - start.y)
      : force,
  );
}

interface ObservedAssembly {
  readonly configuration: Configuration;
  readonly contacts: readonly Contact[];
  readonly impacts: readonly Impact[];
  readonly reception?: Received;
  readonly stock?: ReadonlyMap<StockDeparture, StockOffer>;
}

function played(
  rapier: Fork | undefined,
  active: AssemblyState,
  input: Batch | undefined,
  interval: Interval,
  events: R.EventQueue | undefined,
  prepare: Parameters<typeof consequence>[4],
  program: Program<Forces>,
) {
  const pushes = input?.pushes ?? empty;
  const planned = input?.reception;
  // [LAW:one-source-of-truth] The same replay program opens the joints
  // before applying the impulses. End-of-solve force releases stay late.
  if (input?.openings) {
    const open = active.links.opening(new Set(input.openings.keys()));
    program.islands(open.finish);
    active = { ...active, links: open.links };
  }
  startMotion(program, pushes.impulses);
  let contacts = quiet;
  const impacts: Impact[] = [];
  let evolving: Configuration = active.fractures.size
    ? { ...active, fractures: noFractures }
    : active;
  let forces = pushes.forces;
  let reception: Received | undefined;
  let finishReception:
    | ((changes: Mutations, state: Configuration) => Configuration)
    | undefined;
  function run(step: Step, offset = step) {
    program.advance(seconds(step), forces, events);
    if (events) {
      const observed = records(
        program.world,
        events,
        evolving.bodies,
        interval,
        offset,
        evolving.pendingContacts,
      );
      const hits = observed.contacts;
      if (observed.pending !== evolving.pendingContacts)
        evolving = { ...evolving, pendingContacts: observed.pending };
      impacts.push(...observed.impacts);
      if (hits.length)
        contacts = contacts.length ? [...contacts, ...hits] : hits;
    }
  }
  if (!rapier || !planned) run(interval.step);
  else {
    const { request, a: parcel, b: pickup } = planned;
    const first = program.world.getRigidBody(parcel.handle);
    const second = program.world.getRigidBody(pickup.handle);
    const massA = parcel.mass;
    const massB = pickup.mass;
    const left = sample(parcel.id, first, massA);
    const right = sample(pickup.id, second, massB);
    const forecast = forecastReception(
      first,
      second,
      { pose: left, shape: parcel.shape },
      { pose: right, shape: pickup.shape },
      interval.step,
    );
    const accepted = (result: ReceptionResult): Received =>
      Object.freeze({
        request,
        result: Object.freeze(result),
      });
    if (!forecast) {
      run(interval.step);
      reception = accepted({
        kind: "none",
        steps: Object.freeze([interval.step]),
      });
    } else {
      const rest: Step = Object.freeze({
        unit: "simulation ms",
        value: interval.step.value - forecast.time.value,
      });
      const steps = Object.freeze(
        [forecast.time, rest].filter((step) => step.value > 0),
      );
      if (forecast.time.value > 0) run(forecast.time);
      const a = sample(parcel.id, first, massA);
      const b = sample(pickup.id, second, massB);
      const measured = forecast.check(a, b);
      if (measured.kind === "meeting") {
        const change = receptionChange(
          rapier,
          request,
          pickup,
          a,
          b,
          measured,
          steps,
        );
        function receiveAtMeeting(changes: Mutations, state: Configuration) {
          const { configuration, result } = change(changes, state);
          reception = accepted(result);
          if (rest.value > 0)
            forces = remainingForces(forces, parcel, pickup, result);
          return configuration;
        }
        // A native end edit is replayed after the solved snapshot.
        if (rest.value > 0) {
          // [LAW:one-source-of-truth] The first substep may have armed
          // contacts. Retire the departing body's onsets with that state.
          evolving = receiveAtMeeting(program, evolving);
        } else finishReception = receiveAtMeeting;
      } else
        reception = accepted({
          kind: "miss",
          witness: measured.witness,
          steps,
        });
      if (rest.value > 0) run(rest, interval.step);
    }
  }
  const configuration = observe(evolving, program.world, pushes, active.bodies);
  const reading: ObservedAssembly = {
    configuration,
    contacts,
    impacts: impacts.length ? Object.freeze(impacts) : noImpacts,
    reception,
  };
  // [LAW:one-source-of-truth] The solved, still intact poses decide
  // conditional openings before the existing topology consequence. A
  // rejected condition delivers neither a split nor an applied command.
  if (input?.splits && input.applied)
    for (const action of input.applied) {
      const end = action.end;
      if (
        end?.kind === "separate" &&
        end.when &&
        !end.when({ get: (id) => poseOf(configuration, id) })
      ) {
        input.splits.delete(end.split.carrier);
        input.applied.delete(action);
      }
    }
  const finishTopology =
    rapier && (input?.releases || input?.splits?.size)
      ? consequence(
          rapier,
          { ...active, links: evolving.links },
          input,
          interval.end.value,
          prepare,
        )
      : undefined;
  const departures = input?.departures;
  const finish =
    finishTopology || finishReception || departures
      ? (changes: Mutations, solved: ObservedAssembly): ObservedAssembly => {
          let configuration = finishTopology
            ? finishTopology(changes, solved.configuration)
            : solved.configuration;
          if (finishReception)
            configuration = finishReception(changes, configuration);
          if (!departures || !rapier)
            return { ...solved, configuration, reception };
          const draft = populate(rapier, changes, configuration);
          const stock = new Map<StockDeparture, StockOffer>();
          for (const [id, request] of configuration.bodies.ordered(
            departures,
          )) {
            const pose = poseOf(configuration, id);
            if (!pose) throw Error("missing solved donor");
            stock.set(request, request.offer(pose, interval));
            draft.remove(id);
          }
          return {
            ...solved,
            configuration: draft.current,
            reception,
            stock,
          };
        }
      : undefined;
  return { reading, finish };
}

function mechanicalExchanges(frame: AssemblyFrame) {
  const later = solvedExchanges(frame);
  if (!frame.openings.size) return later;
  const transfers = [];
  for (const receipt of frame.openings)
    if (hasKick(receipt))
      transfers.push(
        exchange(
          receipt.support,
          receipt.ticket.part,
          "departure",
          receipt,
          (v) => v,
        ),
      );
  return [...transfers, ...later];
}

function solvedExchanges(frame: AssemblyFrame) {
  const contacts = reactions(frame);
  const accepted = frame[received];
  if (
    accepted?.result.kind !== "latched" &&
    accepted?.result.kind !== "collected"
  )
    return contacts;
  const { request, result } = accepted;
  const evidence = exchange(
    request.parcel,
    request.pickup,
    result.kind === "latched" ? "latch" : "collection",
    result,
    (value) => value,
  );
  const position = frame.contacts.filter(
    (hit) =>
      hit.kind === "solved" && hit.offset.value <= result.witness.time.value,
  ).length;
  return [
    ...contacts.slice(0, position),
    evidence,
    ...contacts.slice(position),
  ];
}

// Only installed state belongs to the live participant. Keep the assembly
// inputs (including the author's scene and the draft) out of its scope.
const receptionSlot = Symbol("one reception in this solve");

function participant<Kick extends AssemblyCommand>(
  rapier?: Fork,
  acceptsReception = false,
) {
  let engine: Engine;
  let events: R.EventQueue | undefined;
  const output = ownedOutput(() => engine.current.value);
  let retired = false;
  function install(
    value: Engine,
  ): Location<AssemblyFrame, AssemblyFrame | BodyEdit> {
    engine = value;
    return {
      read: output.read,
      retain: output.retain,
      prepare(next) {
        if ("kind" in next) {
          if (!rapier) throw Error("fixed box roster");
          const base = engine;
          const change = amend(rapier, base.current, next);
          if (retired || engine !== base) throw RangeError("inactive assembly");
          if (!change) return { read: () => base.current.value, publish() {} };
          if (typeof change !== "function") {
            // The pose reader belongs to the physical configuration. A future
            // attachment choice changes just the accepted connection reading.
            const value = Object.freeze({
              ...base.current.value,
              connection: change.connection,
            });
            const current = { ...base.current, links: change, value };
            return {
              read: () => current.value,
              publish() {
                base.current = current;
              },
            };
          }
          const updated = own(rapier, base.simulation.copy(), change);
          return {
            read: () => updated.current.value,
            publish() {
              base.simulation.retire();
              engine = updated;
            },
            discard() {
              updated.simulation.retire();
            },
          };
        }
        return output.prepare(next);
      },
      retire() {
        retired = true;
        events?.free();
        engine.simulation.retire();
      },
    };
  }
  let compiled: WeakMap<Separation, ReturnType<typeof replacement>> | undefined;
  function prepare(split: Separation, current: AssemblyFrame) {
    const ready = compiled?.get(split);
    if (ready) return ready;
    const plate = current[plateOf](split.carrier);
    if (!rapier || !plate) throw RangeError("expected a live plate");
    const apply = replacement(rapier, split, plate);
    (compiled ??= new WeakMap()).set(split, apply);
    return apply;
  }
  const receiver: Receiver<Kick, Batch, readonly [AssemblyFrame]> = {
    submissionKey: rapier
      ? (input) => {
          if (Reception.is(input)) return receptionSlot;
          if (StockDeparture.is(input)) return input.donor;
          if (Actuation.is(input))
            return input.end?.kind === "separate"
              ? input.end.split.carrier
              : (input.release?.id ?? input);
          return undefined;
        }
      : undefined,
    validateSubmission: {
      output: 0,
      check(kick, current) {
        if (Reception.is(kick)) {
          if (!acceptsReception)
            throw RangeError("expected a load on this inlet");
          prepareReception(kick, current);
          return;
        }
        if (Dispatch.is(kick))
          throw RangeError("expected a computed departure");
        if (StockDeparture.is(kick)) {
          kick.validate(stockDonor(current, kick.donor));
          return;
        }
        const { split } = command(kick, current, rapier && current.connection);
        if (split) prepare(split, current);
      },
    },
    receive(batch) {
      const current = engine.current.value;
      const loads: PointCommand[] = [];
      let openings: Map<ConnectionId, ReturnType<typeof opening>> | undefined;
      let reception: Batch["reception"];
      let departures: Map<BodyId, StockDeparture> | undefined;
      for (const kick of batch) {
        if (Reception.is(kick)) {
          if (reception || !acceptsReception)
            throw RangeError("conflicting reception");
          reception = prepareReception(kick, current);
        } else if (StockDeparture.is(kick)) {
          const { donor } = kick;
          if (departures?.has(donor))
            throw RangeError("conflicting stock departures");
          kick.validate(stockDonor(current, donor));
          (departures ??= new Map()).set(donor, kick);
        } else if (Dispatch.is(kick)) {
          if (openings?.has(kick.ticket.joint))
            throw RangeError("conflicting departures");
          const release = opening(kick, current, engine.current.bodies);
          (openings ??= new Map()).set(kick.ticket.joint, release);
          loads.push(...openingLoads(release));
        } else loads.push(kick);
      }
      const mechanics = combine(
        loads,
        current,
        rapier && current.connection,
        engine.current.bodies,
      );
      for (const id of departures?.keys() ?? []) {
        if (
          mechanics.splits?.has(id) ||
          reception?.a.id === id ||
          reception?.b.id === id
        )
          throw RangeError("conflicting changes to the departing stock");
      }
      for (const { ticket, support } of openings?.values() ?? []) {
        if (
          mechanics.releases?.has(ticket.joint) ||
          [support, ticket.part].some(
            (id) =>
              mechanics.splits?.has(id) ||
              departures?.has(id) ||
              reception?.a.id === id ||
              reception?.b.id === id,
          )
        )
          throw RangeError("conflicting departure");
      }
      return { ...mechanics, reception, departures, openings };
    },
  };
  const rule: Evolution<
    undefined,
    Batch | undefined,
    readonly [AssemblyFrame],
    Contact["kind"]
  > = {
    initial: undefined,
    supports(step) {
      return seconds(step) > 0;
    },
    evolve(prior, input, interval) {
      if (rapier) events ??= new rapier.EventQueue(true);
      const active = engine.current;
      const outcome = engine.simulation.step((program) =>
        played(rapier, active, input, interval, events, prepare, program),
      );
      if (outcome.kind === "lost state") return outcome;
      const { configuration, contacts, impacts, reception, stock } =
        outcome.reading;
      const proposed = frame(configuration, {
        contacts,
        impacts,
        participants: active.bodies,
        applied: input?.applied,
        openings:
          input?.openings &&
          receipts(
            Array.from(input.openings.values(), (v) =>
              Object.freeze({ ...v, interval }),
            ),
          ),
        reception,
        stock,
      });
      return {
        next: prior,
        output: [
          output.stage(proposed.value, () => {
            engine.simulation.publish();
            engine.current = proposed;
          }),
        ] as const,
        occurrences: contactEvents(proposed.value.contacts),
        needs:
          proposed.moving.size || input?.releases || input?.splits?.size
            ? [{ kind: "advance" as const, cause: "motion" }]
            : [],
      };
    },
  };
  return { install, receiver, rule };
}

export function boxes<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Native,
  scene: Scene,
): readonly [
  Local<Reading<W, Frame> & Lifetime<W>>,
  Local<Receiving<W, Strike>>,
] {
  const { install, receiver, rule } = participant<Strike>();
  const state = draft.admit<AssemblyFrame>(() =>
    install(
      create(rapier, scene.gravity, (draft) => {
        for (const box of scene.bodies) {
          const { id, x, y, motion } = box;
          const { collider, profile } = cuboid(rapier, box, motion);
          draft.add({ id, x, y, motion }, 0, collider, profile);
        }
      }),
    ),
  );
  const owner = draft.receive([whole(state, Object.is)], receiver, rule);
  return [state, owner];
}

function admittedAssembly<W extends symbol, Kick extends AssemblyCommand>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: ReceptionAssembly,
  acceptsReception: boolean,
) {
  const { install, rule, receiver } = participant<Kick>(
    rapier,
    acceptsReception,
  );
  const state = draft.admit(() =>
    install(
      create(rapier, scene.gravity, (draft, world) => {
        const iterations = scene.solverIterations;
        if (iterations !== undefined) {
          if (
            !Number.isInteger(iterations) ||
            iterations < 1 ||
            iterations > 0xffffffff
          )
            throw RangeError("invalid iteration count");
          world.numSolverIterations = iterations;
        }
        for (const body of scene.bodies) insert(rapier, draft, body);
      }),
    ),
  );
  const bodies = whole(state, (a, b) => a.get === b.get, {
    has: (frame, id) => frame.participated(id),
    exchanges: mechanicalExchanges,
  });
  const owner = draft.receive(
    [bodies],
    acceptsReception ? throughViews(receiver) : receiver,
    rule,
  );
  return [state, owner] as const;
}

export function assembly<W extends symbol, const S extends symbol = symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: Assembly<S>,
): readonly [
  Local<Reference<W, AssemblyFrame<S>, BodyEdit<S>>>,
  Local<Receiving<W, AssemblyInput> & Events<W, Contact["kind"]>>,
];
export function assembly<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: Assembly,
) {
  return admittedAssembly<W, AssemblyInput>(draft, rapier, scene, false);
}

export function assemblyWithReception<
  W extends symbol,
  const S extends symbol = symbol,
>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: ReceptionAssembly<S>,
): readonly [
  Local<Reference<W, AssemblyFrame<S>, BodyEdit<S>>>,
  Local<Receiving<W, AssemblyInput>>,
  Local<Receiving<W, Reception<S>>>,
  Local<Events<W, Contact["kind"]> & Lifetime<W>>,
];
export function assemblyWithReception<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: ReceptionAssembly,
) {
  const [state, owner] = admittedAssembly<W, AssemblyCommand>(
    draft,
    rapier,
    scene,
    true,
  );
  return [state, ...receptionPorts(owner), owner] as const;
}

function receptionPorts<W extends symbol>(
  owner: Local<Receiving<W, AssemblyCommand>>,
) {
  // [LAW:decomposition] Each command shares the same native owner.
  const loads = externalInput(
    owner,
    (load: AssemblyInput) => {
      if (Reception.is(load) || StockDeparture.is(load))
        throw RangeError("expected a point load");
      return load;
    },
    loadView,
  );
  const receptions = externalInput(owner, (request: Reception) =>
    captureReception(request),
  );
  return [loads, receptions] as const;
}

export function assemblyWithStock<
  W extends symbol,
  const S extends symbol = symbol,
>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: ReceptionAssembly<S>,
): readonly [
  Local<Reference<W, AssemblyFrame<S>, BodyEdit<S>>>,
  Local<Receiving<W, AssemblyInput>>,
  Local<Receiving<W, Reception<S>>>,
  Local<Events<W, Contact["kind"]> & Lifetime<W>>,
  Local<ComputedReceiving<W, StockDeparture, AssemblyFrame<S>>>,
];
export function assemblyWithStock<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: ReceptionAssembly,
) {
  const [state, owner] = admittedAssembly<W, AssemblyCommand>(
    draft,
    rapier,
    scene,
    true,
  );
  const stock = computedInput(owner, state, (request: StockDeparture) => {
    if (!StockDeparture.is(request))
      throw RangeError("expected a stock departure");
    return request;
  });
  return [state, ...receptionPorts(owner), owner, stock] as const;
}
