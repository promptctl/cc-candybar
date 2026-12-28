import { whole } from "./output.js";
import type { TimedEdit } from "./declaration.js";
import type { Receiver, Step } from "./description.js";
import type { Local, Reading, Lifetime, Receiving } from "./access.js";
import type { AppliedLoad, LoadReceiver } from "./loads.js";
import { recoverable } from "./recovery.js";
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

function sample(id: symbol, body: R.RigidBody) {
  const { x, y } = body.translation();
  const speed = body.linvel();
  return Object.freeze({
    id,
    x,
    y,
    angle: body.rotation(),
    vx: speed.x,
    vy: speed.y,
    spin: body.angvel(),
    sleeping: body.isSleeping(),
  });
}
export type Pose = ReturnType<typeof sample>;
export interface Frame {
  readonly get: (id: symbol) => Pose | undefined;
}

export type Strike = AppliedLoad<LoadReceiver<symbol, "N s">>;

function frame(
  moving: ReadonlyMap<symbol, Pose>,
  still: ReadonlyMap<symbol, Pose>,
): Frame {
  return Object.freeze({
    get: (id: symbol) => moving.get(id) ?? still.get(id),
  });
}

interface Push {
  readonly handle: number;
  readonly impulse: { x: number; y: number };
  readonly at: { x: number; y: number };
}

function integrate(world: R.World, pushes: readonly Push[]) {
  for (const { handle, impulse, at } of pushes)
    world.getRigidBody(handle).applyImpulseAtPoint(impulse, at, true);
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
      moving,
      still,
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
  { bodies, dynamic }: Engine,
  { target, at, x, y }: Strike,
): Push {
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
function observe(engine: Engine, world: R.World, pushes: readonly Push[]) {
  const changed = new Set(engine.moving.keys());
  for (const { handle } of pushes) changed.add(engine.dynamic.get(handle)!);
  world.forEachActiveRigidBody((body) =>
    changed.add(engine.dynamic.get(body.handle)!),
  );
  const moving = new Map<symbol, Pose>();
  let still = engine.still;
  for (const id of changed) {
    const pose = sample(id, world.getRigidBody(engine.bodies.get(id)!));
    if (pose.sleeping || still.has(id)) {
      if (still === engine.still) still = new Map(still);
      if (pose.sleeping) still.set(id, pose);
      else still.delete(id);
    }
    if (!pose.sleeping) moving.set(id, pose);
  }
  return { moving, still, value: frame(moving, still) };
}

export function boxes<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Native,
  scene: Scene,
): readonly [
  Local<Reading<W, Frame> & Lifetime<W>>,
  Local<Receiving<W, Strike>>,
] {
  let engine: ReturnType<typeof acquire>;
  let proposed: ReturnType<typeof observe> | undefined;
  const state = draft.admit<Frame>(() => {
    engine = acquire(rapier, scene);
    let current = frame(engine.moving, engine.still);
    return {
      read: () => current,
      prepare(next) {
        const trial = proposed;
        if (!trial || next !== trial.value)
          throw Error("only the solver can write mechanical state");
        return {
          read: () => next,
          publish() {
            current = next;
            engine.moving = trial.moving;
            engine.still = trial.still;
            proposed = undefined;
          },
        };
      },
      retire() {
        engine.simulation.retire();
      },
    };
  });
  const receiver: Receiver<Strike, readonly Strike[]> = {
    validateSubmission(kick) {
      command(engine, kick);
    },
    receive: (batch) => batch,
  };
  const owner = draft.receive([whole(state, Object.is)], receiver, {
    initial: 0,
    supports(step) {
      return seconds(step) > 0;
    },
    evolve(prior, batch, interval) {
      const pushes = batch?.map((kick) => command(engine, kick)) ?? [];
      const world = engine.simulation.step(
        prior,
        seconds(interval.step),
        pushes,
      );
      proposed = observe(engine, world, pushes);
      return {
        next: prior + 1,
        output: [proposed.value] as const,
        needs: proposed.moving.size
          ? [{ kind: "advance" as const, cause: "motion" }]
          : [],
      };
    },
  });
  return [state, owner] as const;
}
