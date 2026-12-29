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
  type BodyId,
  type BodyLoad,
  type Loads,
} from "./point-load.js";
import {
  fasten,
  lookup,
  requireFree,
  type Connection,
  type Connections,
  type Fasten,
} from "./connection.js";
import { lamina, collision } from "./profile.js";
import type { Region } from "./region.js";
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

import { recoverable, InvalidState } from "./recovery.js";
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
  | Fasten<S>
  | { readonly kind: "rotate"; readonly id: symbol; readonly angle: number }
  | { readonly kind: "remove"; readonly id: symbol }
  | { readonly kind: "add"; readonly body: Body }
  | { readonly kind: "replace"; readonly id: symbol; readonly body: Body };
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
function sample(id: symbol, body: R.RigidBody) {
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
export type Pose = ReturnType<typeof sample>;
export interface Frame<S extends symbol = symbol> {
  readonly member: (description: symbol) => BodyId<S> | undefined;
  readonly get: (id: symbol) => Pose | undefined;
}

export interface AssemblyFrame<S extends symbol = symbol> extends Frame<S> {
  readonly connection: (key: symbol) => Connection<S> | undefined;
  readonly contacts: readonly Contact[];
}

function frame(
  moving: Map<symbol, Pose>,
  still: Map<symbol, Pose>,
  member: Frame["member"],
  connection: AssemblyFrame["connection"],
  contacts = quiet,
) {
  const value: AssemblyFrame = Object.freeze({
    member,
    connection,
    contacts,
    get: (id: symbol) => moving.get(id) ?? still.get(id),
  });
  return { moving, still, value };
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
function collider(rapier: Fork, shape: Body["shape"], motion: Box["motion"]) {
  const { kind } = shape;
  if (kind === "box") return cuboid(rapier, shape, motion);
  if (kind !== "plate") throw Error("unsupported shape");
  const { region, metresPerUnit } = shape;
  return motion.kind === "fixed"
    ? new rapier.ColliderDesc(
        collision(rapier, region, { metresPerUnit }).shape,
      )
    : lamina(rapier, region, {
        metresPerUnit,
        kilogramsPerSquareMetre: motion.density,
      }).collider;
}

// Membership edits use a private native copy. Ordinary steps share the
// accepted roster and only visit moving or newly awakened members.
function populate(rapier: Native, world: R.World, prior?: Engine) {
  const bodies = new Map(prior?.bodies);
  const handles = new Map(prior?.handles);
  const names = new Map(prior?.names);
  const links: Connections = prior?.links ?? new Map();
  const current = frame(
    new Map(prior?.current.moving),
    new Map(prior?.current.still),
    names.get.bind(names),
    prior?.current.value.connection ?? lookup(links),
  );
  const engine = {
    simulation: recoverable(rapier.World, world, integrate),
    bodies,
    handles,
    names,
    links,
    current,
  };
  return {
    engine,
    remove(id: symbol, member: { key: symbol; handle: number }) {
      world.removeRigidBody(world.getRigidBody(member.handle));
      bodies.delete(id);
      handles.delete(member.handle);
      current.moving.delete(id);
      current.still.delete(id);
      names.delete(member.key);
    },
    add(
      spec: Pick<Box, "id" | "motion" | "x" | "y">,
      id: symbol,
      angle: number,
      shape: R.ColliderDesc,
    ) {
      const { id: key, x, y, motion } = spec;
      if (names.has(key)) throw Error("duplicate body");
      const desc =
        motion.kind === "fixed"
          ? rapier.RigidBodyDesc.fixed()
          : rapier.RigidBodyDesc.dynamic().setLinvel(
              finite(motion.vx ?? 0),
              finite(motion.vy ?? 0),
            );
      const body = world.createRigidBody(
        desc.setTranslation(finite(x), finite(y)).setRotation(finite(angle)),
      );
      world.createCollider(shape, body);
      if (motion.kind === "dynamic") {
        inertial(body.mass());
        inertial(body.principalInertia());

        current.moving.set(id, sample(id, body));
      } else current.still.set(id, sample(id, body));
      handles.set(body.handle, id);
      bodies.set(id, {
        key,
        handle: body.handle,
        dynamic: motion.kind === "dynamic",
      });
      names.set(key, id as BodyId);
    },
  };
}

interface Engine {
  links: Connections;
  simulation: ReturnType<typeof recoverable<Loads>>;
  bodies: Map<symbol, { key: symbol; handle: number; dynamic: boolean }>;
  handles: Map<number, symbol>;
  names: Map<symbol, BodyId>;
  current: ReturnType<typeof frame>;
}

function own(world: R.World, initialize: (world: R.World) => Engine) {
  try {
    return initialize(world);
  } catch (error) {
    world.free();
    throw error;
  }
}
function build(
  rapier: Native,
  world: R.World,
  configure: (draft: ReturnType<typeof populate>, world: R.World) => void,
  prior?: Engine,
) {
  return own(world, (w) => {
    const draft = populate(rapier, w, prior);
    configure(draft, w);
    return draft.engine;
  });
}
function create(rapier: Native, { x, y }: Scene["gravity"]) {
  return new rapier.World({ x: finite(x), y: finite(y) });
}
function insert(
  rapier: Fork,
  draft: ReturnType<typeof populate>,
  body: Body,
  id = body.id,
) {
  const { x, y, motion, angle = 0, shape } = body;
  const desc = collider(rapier, shape, motion)
    .setSensor(body.sensor ?? false)
    .setActiveEvents(
      rapier.ActiveEvents.COLLISION_EVENTS |
        rapier.ActiveEvents.CONTACT_FORCE_EVENTS,
    )
    .setContactForceEventThreshold(0);
  const { friction, restitution } = body;
  if (friction !== undefined) desc.setFriction(nonnegative(friction));
  if (restitution !== undefined) desc.setRestitution(nonnegative(restitution));
  draft.add({ id, x, y, motion }, Symbol("body"), angle, desc);
}
function nonnegative(n: number) {
  if (n < 0) throw RangeError("negative contact coefficient");
  return finite(n);
}

// Resolve the request before touching live native state. Even taking
// a snapshot can trap. Pose changes preserve the entire membership.
function amend(
  rapier: Fork,
  base: Engine,
  edit: BodyEdit,
): ((world: R.World) => Engine) | undefined {
  function existing(id: symbol) {
    const member = base.bodies.get(id);
    if (!member) throw RangeError("inactive body");
    return member;
  }
  const { kind } = edit;
  if (kind === "fasten") {
    const join = fasten(base.links, edit, existing);
    return (world) =>
      own(world, (w) => {
        const links = join(w, rapier.JointData);
        const { moving, still, value } = base.current;
        return {
          ...base,
          links,
          simulation: recoverable(rapier.World, w, integrate),
          current: frame(moving, still, value.member, lookup(links)),
        };
      });
  }
  if (kind === "rotate") {
    const { id } = edit;
    const { handle } = existing(id);
    const angle = finite(edit.angle);
    if (angle === base.current.value.get(id)!.angle) return undefined;
    return (world) =>
      own(world, (w) => {
        const body = w.getRigidBody(handle);
        body.setRotation(angle, true);
        return {
          ...base,
          simulation: recoverable(rapier.World, w, integrate),
          current: readPoses(base, w, [id], new Map(base.current.moving)),
        };
      });
  }
  if (kind !== "add" && kind !== "remove" && kind !== "replace")
    throw RangeError("unknown body edit");
  const remove = (id: symbol) => ({ id, member: existing(id) });
  const removed = kind === "add" ? undefined : remove(edit.id);
  if (removed) requireFree(base.links, removed.id);
  const body = kind === "remove" ? undefined : edit.body;
  const key = body?.id;
  if (
    kind !== "remove" &&
    (!key || (base.names.has(key) && base.names.get(key) !== removed?.id))
  )
    throw RangeError("missing or occupied body key");
  return (world) =>
    build(
      rapier,
      world,
      (draft) => {
        if (removed) draft.remove(removed.id, removed.member);
        if (body && key) insert(rapier, draft, body, key);
      },
      base,
    );
}

function seconds(step: Step) {
  return positive(step.value / 1000);
}

// Include both sides of a sleep transition. A just-slept body can already
// have left Rapier's active list, and a collision can awaken a new one.
function observe(
  engine: Engine,
  world: R.World,
  pushes: Loads,
  contacts: readonly Contact[],
) {
  const { current, handles } = engine;
  const changed = new Set(current.moving.keys());
  for (const { handle } of pushes) changed.add(handles.get(handle)!);
  world.forEachActiveRigidBody((body) =>
    changed.add(handles.get(body.handle)!),
  );
  return readPoses(engine, world, changed, new Map(), contacts);
}

function readPoses(
  { current, bodies }: Engine,
  world: R.World,
  changed: Iterable<symbol>,
  moving: Map<symbol, Pose>,
  contacts = quiet,
) {
  let still = current.still;
  for (const id of changed) {
    const { handle, dynamic } = bodies.get(id)!;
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
  return frame(
    moving,
    still,
    current.value.member,
    current.value.connection,
    contacts,
  );
}

// Only installed state belongs to the live participant. Keep the assembly
// inputs (including the author's scene and the draft) out of its scope.
function participant<Kick extends Strike | BodyLoad>(rapier?: Fork) {
  let engine: Engine;
  let events: R.EventQueue | undefined;
  let proposed: Engine["current"] | undefined;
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
          const change = amend(rapier, base, next);
          if (retired || engine !== base) throw RangeError("inactive assembly");
          if (!change) return { read: () => base.current.value, publish() {} };
          const updated = change(base.simulation.copy());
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
            engine.current = trial;
            engine.simulation.publish();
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
  function resolve(frame: Frame) {
    return (id: symbol) => {
      const member = engine.bodies.get(id);
      const pose = frame.get(id);
      if (member?.dynamic && pose) return { handle: member.handle, pose };
      return undefined;
    };
  }
  const receiver: Receiver<Kick, Loads, readonly [AssemblyFrame]> = {
    validateSubmission: {
      output: 0,
      check(kick, current) {
        command(kick, resolve(current), !!rapier);
      },
    },
    receive(batch) {
      return combine(batch, resolve(engine.current.value), !!rapier);
    },
  };
  const rule: Evolution<
    undefined,
    Loads | undefined,
    readonly [AssemblyFrame],
    Contact["kind"]
  > = {
    initial: undefined,
    supports(step) {
      return seconds(step) > 0;
    },
    evolve(prior, input, interval) {
      const pushes = input ?? empty;
      if (rapier) events ??= new rapier.EventQueue(true);
      const outcome = engine.simulation.step(
        seconds(interval.step),
        pushes,
        (world) =>
          observe(
            engine,
            world,
            pushes,
            events ? records(world, events, engine.handles, interval) : quiet,
          ),
        events,
      );
      if (outcome.kind === "lost state") return outcome;
      proposed = outcome.reading;
      return {
        next: prior,
        output: [proposed.value] as const,
        occurrences: contactEvents(proposed.value.contacts),
        needs: proposed.moving.size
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
      build(rapier, create(rapier, scene.gravity), (draft) => {
        for (const box of scene.bodies) {
          const { id, x, y, motion } = box;
          draft.add({ id, x, y, motion }, id, 0, cuboid(rapier, box, motion));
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
  Local<Receiving<W, BodyLoad> & Events<W, Contact["kind"]>>,
];
export function assembly<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: Assembly,
): readonly [
  Local<Reference<W, AssemblyFrame, BodyEdit>>,
  Local<Receiving<W, BodyLoad> & Events<W, Contact["kind"]>>,
] {
  const { install, rule, receiver } = participant<BodyLoad>(rapier);
  const state = draft.admit<AssemblyFrame, BodyEdit>(() =>
    install(
      build(rapier, create(rapier, scene.gravity), (draft, world) => {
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
  const bodies = whole(state, Object.is, {
    has: (frame, id) => !!frame.get(id),
    exchanges: reactions,
  });
  const owner = draft.receive([bodies], receiver, rule);
  return [state, owner];
}
