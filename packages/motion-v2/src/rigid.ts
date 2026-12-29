import { rotated } from "./placement.js";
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
  Receiving,
  Location,
  Reference,
} from "./access.js";
import type { AppliedLoad, LoadReceiver } from "./loads.js";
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

type Fork = Native & Parameters<typeof collision>[0];
export type Body = Pick<Box, "id" | "x" | "y" | "motion"> & {
  readonly angle?: number;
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
export type BodyEdit =
  | { readonly kind: "rotate"; readonly id: symbol; readonly angle: number }
  | { readonly kind: "remove"; readonly id: symbol }
  | { readonly kind: "add"; readonly body: Body }
  | { readonly kind: "replace"; readonly id: symbol; readonly body: Body };
export interface Assembly {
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
declare const admitted: unique symbol;
export interface BodyIdentity {
  readonly [admitted]: true;
}
export type BodyId = symbol & BodyIdentity;
export interface Frame {
  readonly member: (description: symbol) => BodyId | undefined;
  readonly get: (id: symbol) => Pose | undefined;
}

export type BodyImpulse = AppliedLoad<LoadReceiver<BodyId, "N s">>;
export type BodyForce = AppliedLoad<LoadReceiver<BodyId, "N">>;
export type BodyLoad = BodyImpulse | BodyForce;
export type Strike = AppliedLoad<LoadReceiver<symbol, "N s">>;

function frame(
  moving: Map<symbol, Pose>,
  still: Map<symbol, Pose>,
  member: Frame["member"],
) {
  const value: Frame = Object.freeze({
    member,
    get: (id: symbol) => moving.get(id) ?? still.get(id),
  });
  return { moving, still, value };
}

interface Load {
  readonly x: number;
  readonly y: number;
  readonly moment: number;
}
type Batch = Partial<Record<"N" | "N s", Load[]>>;
interface MotionInput {
  readonly handle: number;
  readonly impulse?: Load;
  readonly force?: Load;
}
type Loads = readonly MotionInput[];
const empty: Loads = [];

// Reduce each component in a reproducible order before touching velocity.
// Retain small residuals even when two large terms cancel.
function total(terms: number[]) {
  let sum = 0,
    correction = 0;
  for (const term of terms.sort((a, b) => Math.abs(b) - Math.abs(a) || a - b)) {
    const next = sum + term;
    correction +=
      Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
    sum = next;
  }
  return sum + correction;
}

function resultant(parts: Load[] | undefined) {
  if (!parts) return;
  if (parts.length === 1) return parts[0]!;
  return {
    x: finite(total(parts.map((p) => p.x))),
    y: finite(total(parts.map((p) => p.y))),
    moment: finite(total(parts.map((p) => p.moment))),
  };
}

// A finite vector can still produce infinite squared speed in Rapier's
// velocity limiting. A range refusal can be retried with a balanced batch.
function speedRange(x: number, y: number, spin: number) {
  finite(x * x + y * y);
  finite(spin * spin);
}

function integrate(world: R.World, loads: Loads) {
  for (const { handle, impulse, force } of loads) {
    const body = world.getRigidBody(handle);
    if (impulse) {
      body.applyImpulse(impulse, true);
      body.applyTorqueImpulse(impulse.moment, true);
      // The next native step can reset an infinite velocity to zero.
      const { vx, vy, spin } = velocity(body);
      speedRange(vx, vy, spin);
    }
    if (force) {
      const dt = world.timestep;
      const inverse = body.invMass();
      const dx = finite(force.x * inverse) * dt;
      const dy = finite(force.y * inverse) * dt;
      const spin = finite(force.moment * body.invPrincipalInertia()) * dt;
      speedRange(dx, dy, spin);
      body.addForce(force, true);
      body.addTorque(force.moment, true);
    }
  }
  world.step();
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
  const dynamic = new Map(prior?.dynamic);
  const names = new Map(prior?.names);
  const current = frame(
    new Map(prior?.current.moving),
    new Map(prior?.current.still),
    names.get.bind(names),
  );
  const engine = {
    simulation: recoverable(rapier.World, world, integrate),
    bodies,
    dynamic,
    names,
    current,
  };
  return {
    engine,
    remove(id: symbol, member: { key: symbol; handle: number }) {
      world.removeRigidBody(world.getRigidBody(member.handle));
      bodies.delete(id);
      dynamic.delete(member.handle);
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
        dynamic.set(body.handle, id);
        current.moving.set(id, sample(id, body));
      } else current.still.set(id, sample(id, body));
      bodies.set(id, { key, handle: body.handle });
      names.set(key, id as BodyId);
    },
  };
}

interface Engine {
  simulation: ReturnType<typeof recoverable<Loads>>;
  bodies: Map<symbol, { key: symbol; handle: number }>;
  dynamic: Map<number, symbol>;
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
  configure: (draft: ReturnType<typeof populate>) => void,
  prior?: Engine,
) {
  return own(world, (w) => {
    const draft = populate(rapier, w, prior);
    configure(draft);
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
  draft.add(
    { id, x, y, motion },
    Symbol("body"),
    angle,
    collider(rapier, shape, motion),
  );
}

// Resolve the request before touching live native state. Even taking
// a snapshot can trap. Pose changes preserve the entire membership.
function amend(
  rapier: Fork,
  base: Engine,
  edit: BodyEdit,
): (world: R.World) => Engine {
  function existing(id: symbol) {
    const member = base.bodies.get(id);
    if (!member) throw RangeError("inactive body");
    return member;
  }
  const { kind } = edit;
  if (kind === "rotate") {
    const { id } = edit;
    const { handle } = existing(id);
    const angle = finite(edit.angle);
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
  const id = kind === "add" ? undefined : edit.id;
  const member = id === undefined ? undefined : existing(id);
  const body = kind === "remove" ? undefined : edit.body;
  const key = body?.id;
  if (
    kind !== "remove" &&
    (!key || (base.names.has(key) && base.names.get(key) !== id))
  )
    throw RangeError("missing or occupied body key");
  return (world) =>
    build(
      rapier,
      world,
      (draft) => {
        if (id && member) draft.remove(id, member);
        if (body && key) insert(rapier, draft, body, key);
      },
      base,
    );
}

function seconds(step: Step) {
  return positive(step.value / 1000);
}

function command(
  { bodies, dynamic }: Pick<Engine, "bodies" | "dynamic">,
  { target, at, x, y }: Strike | BodyLoad,
  proposed: Frame,
  assembly: boolean,
) {
  const { id, accepts } = target;
  const { frame } = at;
  const handle = bodies.get(id)?.handle;
  const pose = proposed.get(id);
  if (
    handle === undefined ||
    !dynamic.has(handle) ||
    !pose ||
    (frame !== "world" && frame.local !== id) ||
    (!assembly && (frame !== "world" || accepts !== "N s")) ||
    (accepts !== "N s" && accepts !== "N") ||
    x.unit !== accepts ||
    y.unit !== accepts
  )
    throw Error("expected a point load on a dynamic body");
  // Both supported shapes place the origin at their mass centre. Keep the
  // arm relative until after taking its moment, even far from world zero.
  const arm =
    frame === "world"
      ? { x: at.x - pose.x, y: at.y - pose.y }
      : rotated(at, pose.angle);
  const dx = finite(x.value),
    dy = finite(y.value);
  const moment = finite(arm.x) * dy - finite(arm.y) * dx;
  finite(moment);
  return { handle, unit: accepts, load: { x: dx, y: dy, moment } };
}

// Include both sides of a sleep transition. A just-slept body can already
// have left Rapier's active list, and a collision can awaken a new one.
function observe(engine: Engine, world: R.World, pushes: Loads) {
  const { current, dynamic } = engine;
  const changed = new Set(current.moving.keys());
  for (const { handle } of pushes) changed.add(dynamic.get(handle)!);
  world.forEachActiveRigidBody((body) =>
    changed.add(dynamic.get(body.handle)!),
  );
  return readPoses(engine, world, changed, new Map());
}

function readPoses(
  { current, bodies, dynamic }: Engine,
  world: R.World,
  changed: Iterable<symbol>,
  moving: Map<symbol, Pose>,
) {
  let still = current.still;
  for (const id of changed) {
    const { handle } = bodies.get(id)!;
    const pose = sample(id, world.getRigidBody(handle));
    const active = dynamic.has(handle) && !pose.sleeping;
    if (!active || still.has(id)) {
      if (still === current.still) still = new Map(still);
      if (!active) still.set(id, pose);
      else still.delete(id);
    }
    if (active) moving.set(id, pose);
    else moving.delete(id);
  }
  return frame(moving, still, current.value.member);
}

// Only installed state belongs to the live participant. Keep the assembly
// inputs (including the author's scene and the draft) out of its scope.
function participant<Kick extends Strike | BodyLoad>(rapier?: Fork) {
  let engine: Engine;
  let proposed: Engine["current"] | undefined;
  let retired = false;
  function install(value: Engine): Location<Frame, Frame | BodyEdit> {
    engine = value;
    return {
      read: () => engine.current.value,
      prepare(next) {
        if ("kind" in next && rapier) {
          const base = engine;
          const change = amend(rapier, base, next);
          if (retired || engine !== base) throw RangeError("inactive assembly");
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
        engine.simulation.retire();
      },
    };
  }
  const receiver: Receiver<Kick, Loads, readonly [Frame]> = {
    validateSubmission: {
      output: 0,
      check(kick, current) {
        command(engine, kick, current, !!rapier);
      },
    },
    receive(batch) {
      const grouped = new Map<number, Batch>();
      for (const kick of batch) {
        const { handle, unit, load } = command(
          engine,
          kick,
          engine.current.value,
          !!rapier,
        );
        let perBody = grouped.get(handle);
        if (!perBody) grouped.set(handle, (perBody = {}));
        (perBody[unit] ??= []).push(load);
      }
      return Array.from(grouped, ([handle, parts]) => ({
        handle,
        impulse: resultant(parts["N s"]),
        force: resultant(parts.N),
      }));
    },
  };
  const rule: Evolution<undefined, Loads | undefined, readonly [Frame]> = {
    initial: undefined,
    supports(step) {
      return seconds(step) > 0;
    },
    evolve(prior, input, interval) {
      const pushes = input ?? empty;
      const outcome = engine.simulation.step(
        seconds(interval.step),
        pushes,
        (world) => observe(engine, world, pushes),
      );
      if (outcome.kind === "lost state") return outcome;
      proposed = outcome.reading;
      return {
        next: prior,
        output: [proposed.value] as const,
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
  const state = draft.admit<Frame>(() =>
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

export function assembly<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Fork,
  scene: Assembly,
): readonly [
  Local<Reference<W, Frame, BodyEdit>>,
  Local<Receiving<W, BodyLoad>>,
] {
  const { install, rule, receiver } = participant<BodyLoad>(rapier);
  const state = draft.admit<Frame, BodyEdit>(() =>
    install(
      build(rapier, create(rapier, scene.gravity), (draft) => {
        for (const body of scene.bodies) insert(rapier, draft, body);
      }),
    ),
  );
  const owner = draft.receive([whole(state, Object.is)], receiver, rule);
  return [state, owner];
}
