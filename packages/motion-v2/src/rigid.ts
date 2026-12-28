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
export interface Frame {
  readonly get: (id: symbol) => Pose | undefined;
}

export type Strike = AppliedLoad<LoadReceiver<symbol, "N s">>;

function frame(moving: Map<symbol, Pose>, still: Map<symbol, Pose>) {
  const value: Frame = Object.freeze({
    get: (id: symbol) => moving.get(id) ?? still.get(id),
  });
  return { moving, still, value };
}

interface Push {
  readonly impulse: { x: number; y: number };
  readonly at: { x: number; y: number };
}
type Blows = ReadonlyMap<number, readonly Push[]>;
const empty: Blows = new Map();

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

function integrate(world: R.World, pushes: Blows) {
  for (const [handle, batch] of pushes) {
    const body = world.getRigidBody(handle);
    if (batch.length === 1) {
      const { impulse, at } = batch[0]!;
      body.applyImpulseAtPoint(impulse, at, true);
    } else {
      const center = body.worldCom();
      const moment = total(
        batch.map(
          ({ at, impulse }) =>
            (at.x - center.x) * impulse.y - (at.y - center.y) * impulse.x,
        ),
      );
      body.applyImpulse(
        {
          x: total(batch.map((p) => p.impulse.x)),
          y: total(batch.map((p) => p.impulse.y)),
        },
        true,
      );
      body.applyTorqueImpulse(moment, true);
    }
    // The next native step can reset an infinite velocity to zero.
    velocity(body);
  }
  world.step();
}

// A finite JS number can overflow the solver's precision. Test the value
// the native computation will actually use, including underflow to zero.
function finite(n: number) {
  const value = Math.fround(n);
  if (!Number.isFinite(value)) throw RangeError("unrepresentable native value");
  return value;
}

function positive(n: number) {
  const value = finite(n);
  if (value <= 0) throw RangeError("expected positive length, density or step");
  return value;
}

function describe(
  rapier: Native,
  motion: Box["motion"],
  shape: R.ColliderDesc,
) {
  if (motion.kind === "fixed") return rapier.RigidBodyDesc.fixed();
  shape.setDensity(positive(motion.density));
  return rapier.RigidBodyDesc.dynamic().setLinvel(
    finite(motion.vx ?? 0),
    finite(motion.vy ?? 0),
  );
}

// One admission owns all the native objects of this coupled solve. Only a
// detached snapshot crosses the provider boundary, including at tick zero.
function acquire(rapier: Native, scene: Scene) {
  const { x, y } = scene.gravity;
  const world = new rapier.World({ x: finite(x), y: finite(y) });
  try {
    const bodies = new Map<symbol, number>();
    const dynamic = new Map<number, symbol>();
    const moving = new Map<symbol, Pose>();
    const still = new Map<symbol, Pose>();
    for (const { id, motion, x, y, halfWidth, halfHeight } of scene.bodies) {
      if (bodies.has(id)) throw Error("duplicate body");
      const shape = rapier.ColliderDesc.cuboid(
        positive(halfWidth),
        positive(halfHeight),
      );
      const desc = describe(rapier, motion, shape);
      const body = world.createRigidBody(
        desc.setTranslation(finite(x), finite(y)),
      );
      world.createCollider(shape, body);
      if (motion.kind === "dynamic") {
        positive(body.mass());
        positive(body.principalInertia());
        dynamic.set(body.handle, id);
        moving.set(id, sample(id, body));
      } else still.set(id, sample(id, body));
      bodies.set(id, body.handle);
    }
    return {
      simulation: recoverable(rapier.World, world, integrate),
      bodies,
      dynamic,
      current: frame(moving, still),
    };
  } catch (error) {
    world.free();
    throw error;
  }
}

function seconds(step: Step) {
  return positive(step.value / 1000);
}

type Engine = ReturnType<typeof acquire>;

function command(
  { bodies, dynamic }: Pick<Engine, "bodies" | "dynamic">,
  { target, at, x, y }: Strike,
): Push & { handle: number } {
  const handle = bodies.get(target.id);
  if (
    handle === undefined ||
    !dynamic.has(handle) ||
    at.frame !== "world" ||
    target.accepts !== "N s" ||
    x.unit !== "N s" ||
    y.unit !== "N s"
  )
    throw Error("expected an impulse on a dynamic body");
  return {
    handle,
    impulse: { x: finite(x.value), y: finite(y.value) },
    at: { x: finite(at.x), y: finite(at.y) },
  };
}

// Include both sides of a sleep transition. A just-slept body can already
// have left Rapier's active list, and a collision can awaken a new one.
function observe(
  { current, dynamic, bodies }: Pick<Engine, "current" | "dynamic" | "bodies">,
  world: R.World,
  pushes: Blows,
) {
  const changed = new Set(current.moving.keys());
  for (const handle of pushes.keys()) changed.add(dynamic.get(handle)!);
  world.forEachActiveRigidBody((body) =>
    changed.add(dynamic.get(body.handle)!),
  );
  const moving = new Map<symbol, Pose>();
  let still = current.still;
  for (const id of changed) {
    const pose = sample(id, world.getRigidBody(bodies.get(id)!));
    if (pose.sleeping || still.has(id)) {
      if (still === current.still) still = new Map(still);
      if (pose.sleeping) still.set(id, pose);
      else still.delete(id);
    }
    if (!pose.sleeping) moving.set(id, pose);
  }
  return frame(moving, still);
}

// Only installed state belongs to the live participant. Keep the assembly
// inputs (including the author's scene and the draft) out of its scope.
function participant() {
  let engine: Engine;
  let proposed: Engine["current"] | undefined;
  function install(value: Engine): Location<Frame> {
    engine = value;
    return {
      read: () => engine.current.value,
      prepare(next) {
        const trial = proposed;
        if (!trial || next !== trial.value)
          throw Error("only the solver can write mechanical state");
        proposed = undefined;
        return {
          read: () => next,
          publish() {
            engine.current = trial;
          },
        };
      },
      retire() {
        engine.simulation.retire();
      },
    };
  }
  const receiver: Receiver<Strike, Blows> = {
    validateSubmission(kick) {
      command(engine, kick);
    },
    receive(batch) {
      const grouped = new Map<number, Push[]>();
      for (const kick of batch) {
        const push = command(engine, kick);
        const group = grouped.get(push.handle);
        if (group) group.push(push);
        else grouped.set(push.handle, [push]);
      }
      return grouped;
    },
  };
  const rule: Evolution<number, Blows | undefined, readonly [Frame]> = {
    initial: 0,
    supports(step) {
      return seconds(step) > 0;
    },
    evolve(prior, pushes = empty, interval) {
      const outcome = engine.simulation.step(
        prior,
        seconds(interval.step),
        pushes,
        (world) => observe(engine, world, pushes),
      );
      if (outcome.kind === "lost state") return outcome;
      proposed = outcome.reading;
      return {
        next: prior + 1,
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
  const { install, receiver, rule } = participant();
  const state = draft.admit(() => install(acquire(rapier, scene)));
  const owner = draft.receive([whole(state, Object.is)], receiver, rule);
  return [state, owner];
}
