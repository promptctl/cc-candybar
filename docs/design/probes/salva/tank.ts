import { rapier as R } from "../../../../packages/motion/src/ready";
export { ready } from "../../../../packages/motion/src/ready";
import {
  Grips,
  type Grip,
  type GripHost,
  type SavedGrip,
} from "../../../../packages/motion/src/grip";
import { constraint } from "../../../../packages/motion/src/joints";
import type { Vec } from "../../../../packages/motion/src/contract";

export const hz = 120,
  dt = 1 / hz,
  width = 1.8,
  height = 1,
  wall = 0.1,
  fill = 0.42;
export const area = width * height * fill,
  density = 1000;
// [LAW:one-source-of-truth] The renderer and the coupled collider use the same four paddle centres.
export const paddleRadius = 0.1,
  reach = 0.36;
export const paddles = Array.from({ length: 4 }, (_, i) => {
  const angle = (i * Math.PI) / 2;
  return { x: reach * Math.cos(angle), y: reach * Math.sin(angle), angle };
});
export const halfStage = 2.15,
  top = 2.32,
  floor = -wall;
export type Load = "water" | "dense" | "ballast";
export type Axle = "skim" | "clear";
export interface Setup {
  readonly load: Load;
  readonly axle: Axle;
  readonly density: number;
}
export const initial: Setup = { load: "water", axle: "skim", density: 1750 };

function water(world: R.World, load: Exclude<Load, "ballast">) {
  const [columns, rows] = load === "water" ? [30, 7] : [100, 21];
  const count = columns * rows;
  // Salva's default 2D volume is 0.8 times the enclosing square.
  const radius = Math.sqrt(area / (3.2 * count));
  const pipeline = new R.FluidsPipeline(world, radius, 2);
  const xy = new Float32Array(count * 2);
  const dx = (width - 4 * radius) / (columns - 1);
  const dy = area / count / dx;
  for (let i = 0; i < count; i++) {
    xy[2 * i] = ((i % columns) - (columns - 1) / 2) * dx;
    xy[2 * i + 1] = 2 * radius + Math.floor(i / columns) * dy;
  }
  const id = pipeline.addFluid(xy, density, { fluid: 0.5, boundary: 1 });
  return { pipeline, id, radius };
}

// At 10× count the impact can drive a sample through the base in one
// interval. Integrate the wall and liquid together at the finer resolution.
function steps(load: Load) {
  return load === "dense" ? 3 : 1;
}

export function tank(setup: Setup) {
  const world = new R.World({ x: 0, y: -9.81 });
  world.timestep = dt / steps(setup.load);
  const origin = world.createRigidBody(R.RigidBodyDesc.fixed());
  const liquid =
    setup.load === "ballast" ? undefined : water(world, setup.load);
  const dynamic = () => R.RigidBodyDesc.dynamic().setCcdEnabled(true);
  const vessel = world.createRigidBody(dynamic().setAngularDamping(0.6));
  function box(body: R.RigidBody, x: number, y: number, w: number, h: number) {
    const shape = R.ColliderDesc.cuboid(w / 2, h / 2)
      .setTranslation(x, y)
      .setDensity(1300)
      .setFriction(0.028);
    const collider = world.createCollider(shape, body);
    liquid?.pipeline.couple(collider);
  }
  // Dynamic sampling projects to the closest face. Overlap the corners
  // and leave depth for fast spray between successive predictions.
  const depth = 0.6;
  box(origin, 0, floor - depth / 2, 2 * (halfStage + depth), depth);
  box(origin, 0, top + depth / 2, 2 * (halfStage + depth), depth);
  for (const sign of [-1, 1]) {
    box(
      origin,
      sign * (halfStage + depth / 2),
      (top + floor) / 2,
      depth,
      top - floor + 2 * depth,
    );
    box(vessel, (sign * (width + wall)) / 2, height / 2, wall, height);
  }
  box(vessel, 0, -wall / 2, width + 2 * wall, wall);
  if (!liquid) {
    world.createCollider(
      R.ColliderDesc.cuboid(width / 2, (height * fill) / 2)
        .setTranslation(0, (height * fill) / 2)
        .setDensity(density),
      vessel,
    );
  }
  const axle: Vec = [0, setup.axle === "skim" ? 0.835 : 1.12];
  const body = world.createRigidBody(
    dynamic()
      .setTranslation(...axle)
      .setRotation(Math.PI / 4)
      .setAngularDamping(1.6),
  );
  for (const { x, y } of paddles) {
    const paddle = world.createCollider(
      R.ColliderDesc.ball(paddleRadius)
        .setTranslation(x, y)
        .setDensity(setup.density),
      body,
    );
    liquid?.pipeline.couple(paddle);
  }
  // [LAW:decomposition] The axle travels with the vessel. The solid ballast
  // occupies the same display plane but cannot block the wheel.
  const axleJoint = world.createImpulseJoint(
    constraint(
      { kind: "pivot" },
      { body: vessel, local: axle },
      { body, local: [0, 0] },
    ),
    vessel,
    body,
    true,
  );
  axleJoint.setContactsEnabled(false);
  return new Tank(setup, world, origin, vessel, body, liquid);
}

type Drive<P> =
  | { kind: "hand"; grip: P; position: Vec; target: Vec }
  | { kind: "shake" | "turn"; start: number; center: Vec; pulls: [P, P] };

function mapDrive<A, B>(
  drive: Drive<A> | undefined,
  map: (pull: A) => B,
): Drive<B> | undefined {
  if (!drive) return;
  if (drive.kind === "hand") return { ...drive, grip: map(drive.grip) };
  return { ...drive, pulls: [map(drive.pulls[0]), map(drive.pulls[1])] };
}
type Pull = Omit<SavedGrip, "id">;
export interface TankState {
  setup: Setup;
  rigid: Uint8Array;
  liquid?: { bytes: Uint8Array; id: R.FluidHandle; radius: number };
  origin: number;
  vessel: number;
  body: number;
  drive?: Drive<Pull>;
  tick: number;
  quiet: number;
  reference?: Float32Array;
}
export class Tank {
  readonly grips: Grips;
  private host: GripHost;
  private drive?: Drive<Grip>;
  tick = 0;
  private quiet = 0;
  private reference?: Float32Array;
  constructor(
    readonly setup: Setup,
    readonly world: R.World,
    readonly origin: R.RigidBody,
    readonly vessel: R.RigidBody,
    readonly body: R.RigidBody,
    readonly liquid: ReturnType<typeof water> | undefined,
    saved?: TankState,
  ) {
    this.setup = { ...setup };
    this.host = {
      partId: vessel.handle,
      dynamic: true,
      covers: () => true,
      frame: (local) => ({ body: vessel, local }),
      wake: () => vessel.wakeUp(),
    };
    const grips: SavedGrip[] = [];
    const ids = mapDrive(structuredClone(saved?.drive), (pull) => {
      const id = Symbol("grip");
      grips.push({ ...pull, id });
      return id;
    });
    this.grips = new Grips(world, origin, undefined, {
      grips,
      resolveHost: (partId) =>
        partId === vessel.handle ? this.host : undefined,
    });
    this.drive = mapDrive(ids, (id) => this.grips.get(id, () => this.wake())!);
    if (saved) {
      this.tick = saved.tick;
      this.quiet = saved.quiet;
      this.reference = saved.reference?.slice();
    }
  }
  capture(): TankState {
    const pulls = this.grips.capture();
    const liquid = this.liquid;
    return {
      setup: { ...this.setup },
      rigid: this.world.takeSnapshot(),
      liquid: liquid && {
        bytes: liquid.pipeline.takeSnapshot(),
        id: liquid.id,
        radius: liquid.radius,
      },
      origin: this.origin.handle,
      vessel: this.vessel.handle,
      body: this.body.handle,
      drive: structuredClone(
        mapDrive(this.drive, (grip) => {
          const { partId, uv, handle } = pulls!.find((p) => p.id === grip.id)!;
          return { partId, uv, handle };
        }),
      ),
      tick: this.tick,
      quiet: this.quiet,
      reference: this.reference?.slice(),
    };
  }
  static open(saved: TankState): Tank {
    const world = R.World.restoreSnapshot(saved.rigid);
    let liquid: Tank["liquid"];
    try {
      const fluid = saved.liquid;
      if (fluid)
        liquid = {
          id: fluid.id,
          radius: fluid.radius,
          pipeline: R.FluidsPipeline.restoreSnapshot(world, fluid.bytes),
        };
      return new Tank(
        saved.setup,
        world,
        world.getRigidBody(saved.origin),
        world.getRigidBody(saved.vessel),
        world.getRigidBody(saved.body),
        liquid,
        saved,
      );
    } catch (error) {
      liquid?.pipeline.free();
      world.free();
      throw error;
    }
  }
  get idle() {
    return this.quiet >= 3;
  }
  private wake() {
    this.quiet = 0;
    this.reference = undefined;
  }
  // Resolve sustained motion at the panel scale. Instantaneous velocities
  // include pressure jitter even in a settled pool.
  private rest() {
    if (this.tick % 30 || this.grips.held) return;
    const xy = this.positions();
    const state = new Float32Array(6 + (xy?.length ?? 0));
    const a = this.vessel.translation(),
      b = this.body.translation();
    state.set([
      a.x,
      a.y,
      this.vessel.rotation(),
      b.x,
      b.y,
      this.body.rotation() * (reach + paddleRadius),
    ]);
    if (xy) state.set(xy, 6);
    const last = this.reference;
    this.reference = state;
    if (!last) return;
    let sum = 0;
    for (let i = 0; i < state.length; i++) {
      const d = state[i]! - last[i]!;
      if (Math.abs(d) > (i < 6 ? 0.005 : 0.01)) {
        this.quiet = 0;
        return;
      }
      sum += d * d;
    }
    this.quiet = sum / state.length < 0.0025 ** 2 ? this.quiet + 1 : 0;
  }
  // [LAW:verifiable-goals] The motor exchanges angular impulse with its mount.
  // A second pulse aims for the requested speed even while the wheel spins.
  spin(direction: -1 | 1) {
    const impulse =
      (direction * 10 - this.body.angvel()) * this.body.principalInertia();
    this.body.applyTorqueImpulse(impulse, true);
    this.vessel.applyTorqueImpulse(-impulse, true);
    this.wake();
  }
  private pull(local: Vec) {
    return this.grips.pick(this.host, local, () => this.wake());
  }
  grab(x: number, y: number) {
    const local = this.vessel.localPoint({ x, y });
    if (
      Math.abs(local.x) > width / 2 + wall ||
      local.y < floor ||
      local.y > height
    )
      return;
    this.release();
    const grip = this.pull([local.x, local.y]);
    grip.move(this.tick * dt * 1000, [x, y]);
    this.drive = { kind: "hand", grip, position: [x, y], target: [x, y] };
    return true;
  }
  move(x: number, y: number) {
    if (this.drive?.kind === "hand") {
      this.drive.target = [
        Math.min(halfStage, Math.max(-halfStage, x)),
        Math.min(top, Math.max(floor, y)),
      ];
    }
  }
  release() {
    this.grips.clear();
    this.drive = undefined;
    this.wake();
  }
  driveVessel(kind: "shake" | "turn") {
    this.release();
    const p = this.vessel.worldPoint({ x: 0, y: height / 2 });
    this.drive = {
      kind,
      start: this.tick,
      center: [p.x, p.y],
      pulls: [this.pull([-0.7, 0.5]), this.pull([0.7, 0.5])],
    };
    // Attach both springs at the command boundary. A save before the
    // first integration now has the same joint identities as a later save.
    this.steer();
  }
  private steer() {
    const drive = this.drive;
    if (!drive) return;
    if (drive.kind === "hand") {
      // A pointer can cross the whole panel in one event. Limit the hand
      // to 4 m/s, leaving the spring and free flight to Rapier.
      const [x, y] = drive.position;
      const dx = drive.target[0] - x,
        dy = drive.target[1] - y;
      const scale = Math.min(1, (4 * dt) / Math.hypot(dx, dy));
      drive.position = [x + dx * scale, y + dy * scale];
      drive.grip.move(this.tick * dt * 1000, drive.position);
      return;
    }
    const t = (this.tick - drive.start) * dt;
    if (t >= 1) {
      this.release();
      return;
    }
    const wave = Math.sin(t * Math.PI);
    const tilt = drive.kind === "turn" ? 0.88 * wave : 0;
    const dx =
      drive.kind === "shake" ? 0.225 * Math.sin(4 * Math.PI * t) * wave : 0;
    drive.pulls.forEach((grip, i) => {
      const arm = i === 0 ? -0.7 : 0.7;
      grip.move(this.tick * dt * 1000, [
        drive.center[0] + dx + arm * Math.cos(tilt),
        drive.center[1] +
          (drive.kind === "turn" ? 0.72 : 0.15) * wave +
          arm * Math.sin(tilt),
      ]);
    });
  }
  positions() {
    return this.liquid?.pipeline.positions(this.liquid.id);
  }
  step(observe?: (pipeline: R.FluidsPipeline) => void) {
    if (this.idle) return;
    this.steer();
    for (let i = 0; i < steps(this.setup.load); i++) {
      if (this.liquid) {
        this.liquid.pipeline.step();
        observe?.(this.liquid.pipeline);
      }
      this.world.step();
    }
    this.tick++;
    this.rest();
  }
  dispose() {
    this.release();
    this.liquid?.pipeline.free();
    this.world.free();
  }
}
