import {
  ColliderDesc,
  Cuboid,
  RigidBodyDesc,
  World as Solver,
  type RigidBody,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Clock, type Piece, type Vec } from "./contract.js";
import { pixelsPerMetre, type Bounds } from "./layout.js";
import type { Properties } from "./rules.js";

const gravity = 9.81;
const frequency = 19; // angular frequency in rad/s
const damping = 2 * 0.73 * frequency;
const dt = 1 / 120;
// [LAW:no-ambient-temporal-coupling] Admit at most twelve full ticks after a stalled
// display. Expose the gap separately from simulated time.
const maxElapsed = 0.1;

function target({ originPx: [x, y], sizePx: [w, h] }: Bounds, [a, b]: Vec) {
  const width = (w * (b - a)) / pixelsPerMetre;
  const height = h / pixelsPerMetre;
  return {
    width,
    height,
    x: (x + (w * (a + b)) / 2) / pixelsPerMetre,
    y: (y + h / 2) / pixelsPerMetre,
  };
}

class Portion {
  private goal: ReturnType<typeof target>;
  private readonly body: RigidBody;

  constructor(
    solver: Solver,
    bounds: Bounds,
    readonly interval: Vec,
    properties: Properties,
  ) {
    this.goal = target(bounds, interval);
    const { x, y, width, height } = this.goal;
    const desc = properties.follow
      ? RigidBodyDesc.dynamic()
          .setCanSleep(false)
          .setLinearDamping(damping)
          .setAngularDamping(damping)
      : RigidBodyDesc.fixed();
    this.body = solver.createRigidBody(desc.setTranslation(x, y));
    solver.createCollider(
      ColliderDesc.cuboid(width / 2, height / 2)
        .setDensity(properties.density)
        // [LAW:comments-carry-meaning] These portions can pass in front of
        // each other. Their colliders supply inertia without contact impulses.
        .setCollisionGroups(0),
      this.body,
    );
    this.body.sleep();
  }

  retire(solver: Solver) {
    solver.removeRigidBody(this.body);
  }

  change(bounds: Bounds) {
    const next = target(bounds, this.interval);
    const { width, height, x, y } = this.goal;
    if (
      x === next.x &&
      y === next.y &&
      width === next.width &&
      height === next.height
    )
      return null;
    return next;
  }

  fit(next: ReturnType<typeof target>) {
    const { width, height } = this.goal;
    const body = this.body;
    if (width !== next.width || height !== next.height) {
      // [LAW:one-source-of-truth] Change the actual shape. Reuse Rapier's
      // mass and inertia on both sides of redistribution, even mid-spin.
      // Geometry remains the fitted target in CSS precision.
      const mass = body.mass(),
        inertia = body.principalInertia();
      const velocity = body.linvel(),
        spin = body.angvel();
      body.collider(0).setShape(new Cuboid(next.width / 2, next.height / 2));
      body.recomputeMassPropertiesFromColliders();
      if (body.isDynamic()) {
        const ratio = mass / body.mass();
        body.setLinvel({ x: velocity.x * ratio, y: velocity.y * ratio }, true);
        body.setAngvel((spin * inertia) / body.principalInertia(), true);
      }
    }
    this.goal = next;
    if (body.isDynamic()) body.wakeUp();
    else body.setTranslation(next, false);
  }

  impulse([u, v]: Vec, [jx, jy]: Vec) {
    const body = this.body;
    const [left, right] = this.interval;
    const { width, height } = this.goal;
    const dx = width * ((u - left) / (right - left) - 0.5);
    const dy = height * (v - 0.5);
    const { x, y } = body.translation();
    const c = Math.cos(body.rotation()),
      s = Math.sin(body.rotation());
    body.applyImpulseAtPoint(
      { x: jx, y: jy },
      { x: x + dx * c - dy * s, y: y + dx * s + dy * c },
      true,
    );
  }

  get dynamic() {
    return this.body.isDynamic();
  }

  get moving() {
    return this.dynamic && !this.body.isSleeping();
  }

  drive() {
    if (!this.moving) return;
    const body = this.body;
    const { x, y } = body.translation();
    const k = body.mass() * frequency ** 2;
    body.resetForces(false);
    body.resetTorques(false);
    // Preload the vertical spring by the weight it has to support. That
    // puts the equilibrium (not the unloaded spring end) at the fitted point.
    body.addForce(
      {
        x: k * (this.goal.x - x),
        y: k * (this.goal.y - y) - body.mass() * gravity,
      },
      false,
    );
    body.addTorque(
      -body.principalInertia() * frequency ** 2 * body.rotation(),
      false,
    );
  }

  settle() {
    if (!this.moving) return;
    const body = this.body;
    const pos = body.translation(),
      vel = body.linvel();
    const { width, height, x, y } = this.goal;
    const radius = Math.hypot(width, height) / 2;
    // Rest discards subpixel residual motion only
    // when the furthest corner, including spin, is within 0.04 CSS px.
    const displacement =
      Math.hypot(x - pos.x, y - pos.y) + radius * Math.abs(body.rotation());
    const speed = Math.hypot(vel.x, vel.y) + radius * Math.abs(body.angvel());
    if ((displacement + speed / frequency) * pixelsPerMetre > 0.04) return;
    body.setTranslation(this.goal, false);
    body.setRotation(0, false);
    body.sleep();
  }

  sample<K>(key: K): Piece<K> {
    const body = this.body;
    const pos = body.translation(),
      vel = body.linvel();
    return {
      key,
      interval: [...this.interval],
      centre: [pos.x, pos.y],
      angle: body.rotation(),
      size: [this.goal.width, this.goal.height],
      velocity: [vel.x, vel.y],
      spin: body.angvel(),
      mass: body.mass(),
      inertia: body.principalInertia(),
    };
  }
}

export class Dynamics<K> {
  private readonly solver = new Solver({ x: 0, y: gravity });
  private bodies: Portion[] = [];
  private lastMs = 0;
  private remainder = 0;
  private untilTick = dt;
  private simulated = 0;
  private omitted = 0;

  constructor(private readonly time: Clock["performance"]) {}

  get moving() {
    return this.bodies.some((body) => body.moving);
  }

  // [LAW:no-ambient-temporal-coupling] Each input advances the old forces to
  // the host's current tick before the solver changes its material or goal.
  private advance() {
    const nowMs = this.time.now();
    if (!Number.isFinite(nowMs) || nowMs < this.lastMs)
      throw new MotionError("The motion clock must be finite and monotonic");
    const elapsed = (nowMs - this.lastMs) / 1000;
    this.lastMs = nowMs;
    if (!this.moving) return;
    const admitted = Math.min(elapsed, maxElapsed);
    this.omitted += elapsed - admitted;
    this.remainder += admitted;
    while (this.remainder + 1e-12 >= this.untilTick) {
      const interval = this.untilTick;
      this.step(interval);
      this.untilTick = dt;
      this.remainder = this.moving ? Math.max(0, this.remainder - interval) : 0;
    }
  }

  private step(seconds: number) {
    for (const body of this.bodies) body.drive();
    this.solver.timestep = seconds;
    this.solver.step();
    for (const body of this.bodies) body.settle();
    this.simulated += seconds;
  }

  // [LAW:no-ambient-temporal-coupling] Split a tick at a change of physical
  // input. Neither a paint nor a change of ink moves that boundary.
  private beforeChange() {
    if (this.remainder <= 0) return;
    this.step(this.remainder);
    this.untilTick -= this.remainder;
    this.remainder = 0;
  }

  // A rejected fit must also be removable if the clock itself failed.
  discard() {
    for (const body of this.bodies) body.retire(this.solver);
    this.bodies = [];
    this.remainder = 0;
    this.untilTick = dt;
  }

  retire() {
    this.advance();
    this.beforeChange();
    this.discard();
  }

  install(bounds: Bounds, spec: Properties) {
    this.retire();
    let left = 0;
    for (const right of [...spec.cuts, 1]) {
      this.bodies.push(new Portion(this.solver, bounds, [left, right], spec));
      left = right;
    }
  }

  refit(bounds: Bounds) {
    this.advance();
    for (const body of this.bodies) {
      const changed = body.change(bounds);
      if (changed) {
        this.beforeChange();
        body.fit(changed);
      }
    }
  }

  kick(at: Vec, impulse: Vec) {
    const body = this.bodies.find(
      ({ interval: [a, b] }) => a <= at[0] && at[0] < b,
    );
    if (
      !body?.dynamic ||
      !(at[1] >= 0 && at[1] < 1) ||
      !impulse.every(Number.isFinite)
    )
      throw new MotionError(
        "Expected a point on a moving control and a finite impulse",
      );
    this.advance();
    this.beforeChange();
    body.impulse(at, impulse);
  }

  sample(key: K | null) {
    this.advance();
    return {
      pieces: key === null ? [] : this.bodies.map((body) => body.sample(key)),
      simulatedSeconds: this.simulated,
      omittedSeconds: this.omitted,
    };
  }

  dispose() {
    this.solver.free();
  }
}
