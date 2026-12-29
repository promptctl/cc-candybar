import {
  contactEvents,
  records,
  quiet,
  reactions,
  type Contact,
} from "./contacts.js";
import {
  combine,
  command,
  type Strike,
  type AssemblyInput,
  Actuation,
  type Loads,
} from "./point-load.js";
import {
  type Connection,
  type ConnectionId,
  type LinkChange,
  Connections,
  type Attachment,
  type Follow,
} from "./connection.js";
import { Roster, type BodyId, type Plate } from "./roster.js";
import { lamina, collision } from "./profile.js";
import { centroid, type Region } from "./region.js";
import { plateFrame } from "./placement.js";
import { finite, positive, inertial } from "./native.js";
import { whole } from "./output.js";
import type { Evolution } from "./evolution.js";
import type { TimedEdit } from "./declaration.js";
import type { Receiver, Step } from "./description.js";
import type {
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
} from "./recovery.js";
import type * as R from "@promptctl/rapier2d-compat";

type Native = Pick<typeof R, "World" | "RigidBodyDesc" | "ColliderDesc">;

export interface Box {
  readonly id: symbol;
  readonly x: number;
  readonly y: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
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
  Parameters<typeof collision>[0] &
  Pick<typeof R, "EventQueue" | "ActiveEvents" | "JointData">;
export type Body = Pick<Box, "id" | "x" | "y" | "motion"> & {
  readonly angle?: number;
  readonly sensor?: boolean;
  readonly friction?: number;
  readonly restitution?: number;
  readonly shape:
    | {
        readonly kind: "box";
        readonly halfWidth: number;
        readonly halfHeight: number;
      }
    | {
        readonly kind: "plate";
        readonly region: Region<symbol>;
        readonly metresPerUnit: number;
      };
};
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
  | { readonly kind: "add"; readonly body: Body }
  | { readonly kind: "replace"; readonly id: BodyId<S>; readonly body: Body };
export interface Assembly<S extends symbol = symbol> {
  readonly solver?: S;
  readonly solverIterations?: number;
  readonly gravity: Scene["gravity"];
  readonly bodies: readonly Body[];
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
function sample<I extends symbol>(id: I, body: R.RigidBody) {
  const { x, y } = body.translation();

  return Object.freeze({
    id,
    x: measured(x),
    y: measured(y),
    angle: measured(body.rotation()),
    ...velocity(body),
    sleeping: body.isSleeping(),
  });
}
export type Pose<I extends symbol = symbol> = ReturnType<typeof sample<I>>;
export interface Frame<S extends symbol = symbol> {
  readonly member: (description: symbol) => BodyId<S> | undefined;
  readonly get: (id: symbol) => Pose<BodyId<S>> | undefined;
}

export interface AssemblyFrame<S extends symbol = symbol> extends Frame<S> {
  readonly canReceive: (id: symbol, source?: Region<symbol>) => boolean;
  readonly participated: (id: symbol) => boolean;
  readonly connection: (key: symbol) => Connection<S> | undefined;
  readonly contacts: readonly Contact[];
  readonly applied: (actuation: Actuation) => boolean;
}

interface Configuration {
  readonly bodies: Roster;
  readonly links: Connections;
  readonly moving: Map<symbol, Pose<BodyId>>;
  readonly still: Map<symbol, Pose<BodyId>>;
}
interface Observation {
  readonly contacts?: readonly Contact[];
  readonly applied?: ReadonlySet<Actuation>;
  readonly participants?: Roster;
}
function poseOf({ moving, still }: Configuration, id: symbol) {
  return moving.get(id) ?? still.get(id);
}
const noActuation = () => false;
function frame(
  state: Configuration,
  { contacts = quiet, applied, participants }: Observation = {},
) {
  const { moving, still, bodies, links } = state;
  const value: AssemblyFrame = Object.freeze({
    member: bodies.member,
    canReceive: bodies.canReceive,
    participated: participants?.has ?? noActuation,
    connection: links.connection,
    contacts,
    applied: applied?.has.bind(applied) ?? noActuation,
    get: (id: symbol) => poseOf(state, id),
  });
  return { moving, still, bodies, links, value };
}

// A finite vector can still produce infinite squared speed in Rapier's
// velocity limiting. A range refusal can be retried with a balanced batch.
function speedRange(x: number, y: number, spin: number) {
  finite(x * x + y * y);
  finite(spin * spin);
}

const empty: Loads = [];
function integrate(world: R.World, loads: Loads, events?: R.EventQueue) {
  for (const { handle, impulse, force } of loads) {
    const body = world.getRigidBody(handle);
    if (impulse) {
      body.applyImpulse(impulse, true);
      body.applyTorqueImpulse(impulse.moment, true);
    }
    // The next native step can reset an infinite velocity to zero.
    const { vx, vy, spin } = velocity(body);
    speedRange(vx, vy, spin);
    if (force) {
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
  }
  world.step(events);
  // Rapier retains applied forces and torques until they are cleared.
  // Replay must see the same one-interval lifetime as the live step.
  for (const { handle, force } of loads)
    if (force) {
      const body = world.getRigidBody(handle);
      body.resetForces(false);
      body.resetTorques(false);
    }
}

function cuboid(
  rapier: Native,
  box: Pick<Box, "halfWidth" | "halfHeight">,
  motion: Box["motion"],
) {
  const shape = rapier.ColliderDesc.cuboid(
    positive(box.halfWidth),
    positive(box.halfHeight),
  );
  if (motion.kind === "dynamic") shape.setDensity(positive(motion.density));
  return shape;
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
  };
  return {
    current,
    remove(id: symbol) {
      changes.local(removeBody(bodies.remove(id)));
      current.moving.delete(id);
      current.still.delete(id);
    },
    add(
      spec: Pick<Box, "id" | "motion" | "x" | "y">,
      angle: number,
      shape: R.ColliderDesc,
      plate?: Plate,
    ) {
      const { id: key, x, y, motion } = spec;
      const desc =
        motion.kind === "fixed"
          ? rapier.RigidBodyDesc.fixed()
          : rapier.RigidBodyDesc.dynamic()
              .setLinvel(finite(motion.vx ?? 0), finite(motion.vy ?? 0))
              .setAngvel(finite(motion.spin ?? 0));
      desc.setTranslation(finite(x), finite(y)).setRotation(finite(angle));
      const body = changes.local(addBody(desc, shape));
      if (motion.kind === "dynamic") {
        inertial(body.mass());
        inertial(body.principalInertia());
      }
      const dynamic = motion.kind === "dynamic";
      const live = bodies.add({ key, handle: body.handle, dynamic, plate });
      const poses = dynamic ? current.moving : current.still;
      poses.set(live, sample(live, body));
    },
  };
}

type AssemblyState = ReturnType<typeof frame>;
type Initialization = (changes: Mutations) => Configuration;
function addBody(desc: R.RigidBodyDesc, shape: R.ColliderDesc) {
  return (world: R.World) => {
    const body = world.createRigidBody(desc);
    world.createCollider(shape, body);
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
function insert(
  rapier: Fork,
  draft: ReturnType<typeof populate>,
  body: Body,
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
  const { kind } = shape;
  let desc: R.ColliderDesc;
  let plate: Plate | undefined;
  if (kind === "box") desc = cuboid(rapier, shape, motion);
  else if (kind === "plate") {
    const { region, metresPerUnit } = shape;
    if (motion.kind === "fixed")
      desc = new rapier.ColliderDesc(
        collision(rapier, region, { metresPerUnit }).shape,
      );
    else {
      const density = motion.density;
      desc = lamina(rapier, region, {
        metresPerUnit,
        kilogramsPerSquareMetre: density,
      }).collider;
      plate = { region, metresPerUnit, density, friction, restitution, sensor };
    }
  } else throw Error("unsupported shape");
  desc
    .setSensor(sensor)
    .setActiveEvents(
      rapier.ActiveEvents.COLLISION_EVENTS |
        rapier.ActiveEvents.CONTACT_FORCE_EVENTS,
    )
    .setContactForceEventThreshold(0);
  if (friction !== undefined) desc.setFriction(nonnegative(friction));
  if (restitution !== undefined) desc.setRestitution(nonnegative(restitution));
  draft.add({ id, x, y, motion }, angle, desc, plate);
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
  function place(body: Body, removed?: BodyId) {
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
  current: Configuration,
  input: ReturnType<typeof combine>,
) {
  const opening = input.releases && current.links.opening(input.releases);
  const remaining = opening?.links ?? current.links;
  const splits = input.splits;
  const pins = splits && remaining.separating(splits);
  const links = pins?.links ?? remaining;
  return (changes: Mutations, evolved: Configuration) => {
    if (opening) changes.islands(opening.finish);
    if (!splits) return { ...evolved, links };
    if (pins) changes.islands(pins.finish);
    const draft = populate(rapier, changes, evolved, links);
    for (const [id, split] of splits) {
      const { region, metresPerUnit, density, friction, restitution, sensor } =
        current.bodies.require(id).plate!;
      const pose = poseOf(evolved, id)!;
      const carrier = plateFrame(region, metresPerUnit);
      draft.remove(id);
      for (const part of split.division.parts) {
        const { x, y, angle, vx, vy, spin } = carrier.motion(
          centroid(part.region),
          pose,
        );
        insert(rapier, draft, {
          id: split.key(part.id),
          x,
          y,
          angle,
          friction,
          restitution,
          sensor,
          motion: { kind: "dynamic", density, vx, vy, spin },
          shape: { kind: "plate", region: part.region, metresPerUnit },
        });
      }
    }
    if (pins)
      return {
        ...draft.current,
        links: pins.rejoin(draft.current.bodies, rapier.JointData, changes),
      };
    return draft.current;
  };
}

function seconds(step: Step) {
  return positive(step.value / 1000);
}

// Include both sides of a sleep transition. A just-slept body can already
// have left Rapier's active list, and a collision can awaken a new one.
function observe(current: Configuration, world: R.World, pushes: Loads) {
  const { bodies } = current;
  const changed = new Set<BodyId>();
  for (const { id } of current.moving.values()) changed.add(id);
  for (const { handle } of pushes) changed.add(bodies.identity(handle));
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
    const pose = sample(id, world.getRigidBody(handle));
    const active = dynamic && !pose.sleeping;
    if (!active || still.has(id)) {
      if (still === current.still) still = new Map(still);
      if (!active) still.set(id, pose);
      else still.delete(id);
    }
    if (active) moving.set(id, pose);
    else moving.delete(id);
  }
  return { moving, still, bodies: current.bodies, links: current.links };
}

// Only installed state belongs to the live participant. Keep the assembly
// inputs (including the author's scene and the draft) out of its scope.
function participant<Kick extends AssemblyInput>(rapier?: Fork) {
  let engine: Engine;
  let events: R.EventQueue | undefined;
  let proposed: AssemblyState | undefined;
  let retired = false;
  function install(
    value: Engine,
  ): Location<AssemblyFrame, AssemblyFrame | BodyEdit> {
    engine = value;
    return {
      read: () => engine.current.value,
      prepare(next) {
        if ("kind" in next && rapier) {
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
        const trial = proposed;
        if (!trial || next !== trial.value)
          throw Error("only the solver can write mechanical state");
        proposed = undefined;
        return {
          read: () => next,
          publish() {
            engine.simulation.publish();
            engine.current = trial;
          },
        };
      },
      retire() {
        retired = true;
        events?.free();
        engine.simulation.retire();
      },
    };
  }
  type Batch = ReturnType<typeof combine>;
  const receiver: Receiver<Kick, Batch, readonly [AssemblyFrame]> = {
    submissionKey: rapier
      ? (input) =>
          Actuation.is(input)
            ? input.end?.kind === "separate"
              ? input.force.target.id
              : (input.release?.id ?? input)
            : undefined
      : undefined,
    validateSubmission: {
      output: 0,
      check(kick, current) {
        command(kick, current, rapier && current.connection);
      },
    },
    receive(batch) {
      const current = engine.current.value;
      return combine(
        batch,
        current,
        rapier && current.connection,
        engine.current.bodies,
      );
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
      const pushes = input?.pushes ?? empty;
      if (rapier) events ??= new rapier.EventQueue(true);
      const finish =
        rapier && (input?.releases || input?.splits)
          ? consequence(rapier, engine.current, input)
          : undefined;
      // Measure on the participants that just solved. Build a public
      // frame only once the end-of-interval membership is known.
      const active = engine.current;
      let contacts: readonly Contact[] = quiet;
      const outcome = engine.simulation.step(
        seconds(interval.step),
        pushes,
        (world) => {
          if (events)
            contacts = records(world, events, active.bodies, interval);
          return observe(active, world, pushes);
        },
        events,
        finish,
      );
      if (outcome.kind === "lost state") return outcome;
      proposed = frame(outcome.reading, {
        contacts,
        participants: active.bodies,
        applied: input?.applied,
      });
      return {
        next: prior,
        output: [proposed.value] as const,
        occurrences: contactEvents(proposed.value.contacts),
        needs:
          proposed.moving.size || finish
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
          draft.add({ id, x, y, motion }, 0, cuboid(rapier, box, motion));
        }
      }),
    ),
  );
  const owner = draft.receive([whole(state, Object.is)], receiver, rule);
  return [state, owner];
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
): readonly [
  Local<Reference<W, AssemblyFrame, BodyEdit>>,
  Local<Receiving<W, AssemblyInput> & Events<W, Contact["kind"]>>,
] {
  const { install, rule, receiver } = participant<AssemblyInput>(rapier);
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
    exchanges: reactions,
  });
  const owner = draft.receive([bodies], receiver, rule);
  return [state, owner];
}
