import type { Location } from "./access.js";
import type { Step } from "./description.js";
import type * as R from "@promptctl/rapier2d-compat";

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

// One admission owns all the native objects of this coupled solve. Only a
// detached snapshot crosses the provider boundary, including at tick zero.
export function boxes(
  rapier: typeof R,
  scene: Scene,
  step: Step,
): Location<Frame> {
  const seconds = positive(step.value / 1000);
  const { x, y } = scene.gravity;
  const world = new rapier.World({ x: finite(x), y: finite(y) });
  try {
    world.timestep = seconds;
    const bodies = new Map<symbol, R.RigidBody>();
    for (const { id, motion, x, y, halfWidth, halfHeight } of scene.bodies) {
      if (bodies.has(id)) throw Error("duplicate body");
      const desc =
        motion.kind === "fixed"
          ? rapier.RigidBodyDesc.fixed()
          : rapier.RigidBodyDesc.dynamic().setLinvel(
              finite(motion.vx ?? 0),
              finite(motion.vy ?? 0),
            );
      const body = world.createRigidBody(
        desc.setTranslation(finite(x), finite(y)),
      );
      const shape = rapier.ColliderDesc.cuboid(
        positive(halfWidth),
        positive(halfHeight),
      );
      if (motion.kind === "dynamic") shape.setDensity(positive(motion.density));
      world.createCollider(shape, body);
      bodies.set(id, body);
    }
    const initial = Object.freeze(
      Array.from(bodies, ([id, body]) => sample(id, body)),
    );
    return {
      read: () => initial,
      prepare() {
        throw Error("only the solver can write mechanical state");
      },
      retire() {
        world.free();
      },
    };
  } catch (error) {
    world.free();
    throw error;
  }
}
