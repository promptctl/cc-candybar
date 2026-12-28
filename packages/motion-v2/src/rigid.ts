import { whole } from "./output.js";
import type { TimedEdit } from "./declaration.js";
import type { Receiver, Step } from "./description.js";
import type { Local, Reading, Lifetime } from "./access.js";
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
export type Frame = readonly Pose[];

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
    const bodies = new Map<symbol, R.RigidBody>();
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
      }
      bodies.set(id, body);
    }
    const snapshot = () =>
      Object.freeze(Array.from(bodies, ([id, body]) => sample(id, body)));
    return {
      world,
      snapshot,
      initial: snapshot(),
      active() {
        for (const body of bodies.values())
          if (body.isDynamic() && !body.isSleeping()) return true;
        return false;
      },
    };
  } catch (error) {
    world.free();
    throw error;
  }
}

function seconds(step: Step) {
  return positive(step.value / 1000);
}

export function boxes<W extends symbol>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  rapier: Native,
  scene: Scene,
): readonly [Local<Reading<W, Frame> & Lifetime<W>>, Local<Lifetime<W>>] {
  let engine: ReturnType<typeof acquire>;
  let proposed: Frame | undefined;
  const state = draft.admit<Frame>(() => {
    engine = acquire(rapier, scene);
    let current = engine.initial;
    return {
      read: () => current,
      prepare(next) {
        if (next !== proposed)
          throw Error("only the solver can write mechanical state");
        return {
          read: () => next,
          publish() {
            current = next;
            proposed = undefined;
          },
        };
      },
      retire() {
        engine.world.free();
      },
    };
  });
  const receiver: Receiver<never, never> = { receive: ([first]) => first };
  const owner = draft.receive([whole(state, Object.is)], receiver, {
    initial: 0,
    supports(step) {
      return seconds(step) > 0;
    },
    evolve(prior, _, interval) {
      engine.world.timestep = seconds(interval.step);
      engine.world.step();
      proposed = engine.snapshot();
      return {
        next: prior + 1,
        output: [proposed] as const,
        needs: engine.active()
          ? [{ kind: "advance" as const, cause: "motion" }]
          : [],
      };
    },
  });
  return [state, owner] as const;
}
