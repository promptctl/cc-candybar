import {
  ColliderDesc,
  RigidBodyDesc,
  World as Solver,
  type RigidBody,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Clock, type Piece, type Vec } from "./contract.js";
import type { Fit } from "./admission.js";
import { pixelsPerMetre, type Bounds, type Sheet } from "./layout.js";
import { contains, cut, refit, type Cut } from "./geometry.js";
import type { Properties } from "./rules.js";

const gravity = 9.81;
const frequency = 19; // angular frequency in rad/s
const damping = 2 * 0.73 * frequency;
const dt = 1 / 120;
const tickPrecision = 1e-12;
// [LAW:no-ambient-temporal-coupling] Admit at most twelve full ticks after a stalled
// display. Expose the gap separately from simulated time.
const maxElapsed = 0.1;

// [LAW:domain-language] The host may reclaim a coasting support for
// 180 ms, even when a stalled display admits less time to the solver.
const reclaimMs = 180;

export interface Fragment<K> {
  readonly cut: Cut;
  readonly pivotPx: Vec;
  readonly pose: Piece<K>;
}
export interface MaterialSample<K> {
  readonly key: K;
  readonly sheet: Sheet;
  readonly fragments: Array<Fragment<K>>;
}

function coordinates([u, v]: Vec, [w, h]: Vec, [left, right]: Vec) {
  return [
    (u - ((left + right) * w) / 2) / pixelsPerMetre,
    (v - h / 2) / pixelsPerMetre,
  ] as const;
}

class Portion {
  private readonly body: RigidBody;
  private pivot: Vec = [0, 0];
  private goal = { x: 0, y: 0 };
  private size: Vec = [0, 0];
  private radius = 0;
  constructor(
    private readonly solver: Solver,
    bounds: Bounds,
    private shape: Cut,
    private readonly density: number,
    follow: boolean,
  ) {
    const desc = follow
      ? RigidBodyDesc.dynamic()
          .setCanSleep(false)
          .setLinearDamping(damping)
          .setAngularDamping(damping)
      : RigidBodyDesc.fixed();
    this.body = solver.createRigidBody(desc);
    try {
      this.geometry(bounds, shape);
      this.target(bounds);
      this.seat();
    } catch (error) {
      this.retire();
      throw error;
    }
  }

  private geometry(bounds: Bounds, shape: Cut) {
    const { body, solver } = this;
    while (body.numColliders()) solver.removeCollider(body.collider(0), false);
    // [LAW:one-source-of-truth] Rapier supplies compound mass and inertia.
    // Its convex hull agrees with a box when two faces tile that box.
    // The triangle primitive gives different inertia for the same sheet.
    for (const face of shape.triangles) {
      const points = new Float32Array(
        face.flatMap((p) => coordinates(p, bounds.sizePx, shape.interval)),
      );
      const hull = ColliderDesc.convexHull(points);
      if (!hull) throw new MotionError("Cannot resolve a material face");
      // [LAW:comments-carry-meaning] Faces supply inertia without contact
      // impulses. Separate portions can pass in front of each other.
      solver.createCollider(
        hull.setDensity(this.density).setCollisionGroups(0),
        body,
      );
    }
    body.recomputeMassPropertiesFromColliders();
    this.shape = shape;
    const [w, h] = bounds.sizePx,
      [a, b] = shape.interval;
    this.size = [((b - a) * w) / pixelsPerMetre, h / pixelsPerMetre];
    const local = body.localCom();
    this.pivot = [
      ((a + b) * w) / 2 + local.x * pixelsPerMetre,
      h / 2 + local.y * pixelsPerMetre,
    ];
    this.radius = 0;
    for (const face of shape.triangles)
      for (const [x, y] of face)
        this.radius = Math.max(
          this.radius,
          Math.hypot(x - this.pivot[0], y - this.pivot[1]) / pixelsPerMetre,
        );
  }

  private target({ originPx: [x, y] }: Bounds) {
    this.goal = {
      x: (x + this.pivot[0]) / pixelsPerMetre,
      y: (y + this.pivot[1]) / pixelsPerMetre,
    };
  }

  private moveCentre({ x, y }: { x: number; y: number }) {
    const { body } = this;
    const local = body.localCom(),
      angle = body.rotation(),
      c = Math.cos(angle),
      s = Math.sin(angle);
    body.setTranslation(
      { x: x - c * local.x + s * local.y, y: y - s * local.x - c * local.y },
      false,
    );
  }

  private seat() {
    this.body.setRotation(0, false);
    this.moveCentre(this.goal);
    this.body.sleep();
  }

  retire() {
    this.solver.removeRigidBody(this.body);
  }

  // [LAW:one-source-of-truth] Redistribute the same linear and angular
  // momenta using the solver's mass properties on either side of a resize.
  reshape(bounds: Bounds, shape: Cut) {
    const { body } = this;
    const centre = body.worldCom();
    const mass = body.mass(),
      inertia = body.principalInertia();
    const velocity = body.linvel(),
      spin = body.angvel();
    this.geometry(bounds, shape);
    if (body.isDynamic()) {
      this.moveCentre(centre);
      const ratio = mass / body.mass();
      body.setLinvel({ x: velocity.x * ratio, y: velocity.y * ratio }, true);
      body.setAngvel((spin * inertia) / body.principalInertia(), true);
    }
  }

  retarget(bounds: Bounds) {
    this.target(bounds);
    if (this.dynamic) this.body.wakeUp();
    else this.seat();
  }

  release() {
    this.body.resetForces(false);
    this.body.resetTorques(false);
    if (this.dynamic) this.body.wakeUp();
  }

  covers(point: Vec) {
    return contains(this.shape.triangles, point);
  }

  impulse([px, py]: Vec, [jx, jy]: Vec) {
    const dx = (px - this.pivot[0]) / pixelsPerMetre,
      dy = (py - this.pivot[1]) / pixelsPerMetre;
    const { body } = this;
    const { x, y } = body.worldCom(),
      c = Math.cos(body.rotation()),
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
    const { x, y } = body.worldCom();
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
    const pos = body.worldCom(),
      vel = body.linvel();
    const { x, y } = this.goal;
    const radius = this.radius;
    // Rest discards subpixel residual motion only
    // when the furthest corner, including spin, is within 0.04 CSS px.
    const displacement =
      Math.hypot(x - pos.x, y - pos.y) + radius * Math.abs(body.rotation());
    const speed = Math.hypot(vel.x, vel.y) + radius * Math.abs(body.angvel());
    if ((displacement + speed / frequency) * pixelsPerMetre > 0.04) return;
    this.seat();
  }

  sample<K>(key: K, status: Piece<K>["status"]): Fragment<K> {
    const body = this.body;
    const pos = body.worldCom(),
      vel = body.linvel();
    return {
      cut: this.shape,
      pivotPx: this.pivot,
      pose: {
        key,
        status,
        interval: [...this.shape.interval],
        centre: [pos.x, pos.y],
        angle: body.rotation(),
        size: [...this.size],
        velocity: [vel.x, vel.y],
        spin: body.angvel(),
        mass: body.mass(),
        inertia: body.principalInertia(),
      },
    };
  }
}

// [LAW:types-are-the-program] Only a retired member has a deadline.
// Material removed while clipped can still coast, without resurfacing.
type Life =
  | { status: "fitted" | "clipped" }
  | { status: "retiring"; expires: number; visible: boolean };
interface Support {
  sheet: Sheet;
  portions: Portion[];
  life: Life;
}

export class Dynamics<K> {
  private readonly solver = new Solver({ x: 0, y: gravity });
  private readonly supports = new Map<K, Support>();
  private lastMs = 0;
  private remainder = 0;
  private untilTick = dt;
  private simulated = 0;
  private omitted = 0;

  constructor(
    private readonly time: Clock["performance"],
    private readonly properties: (key: K) => Properties,
  ) {}

  get moving() {
    for (const support of this.supports.values())
      if (support.portions.some((p) => p.moving)) return true;
    return false;
  }

  // [LAW:no-ambient-temporal-coupling] Each input advances the old forces to
  // the host's current tick before the solver changes its material or goal.
  private advance() {
    const nowMs = this.time.now();
    if (!Number.isFinite(nowMs) || nowMs < this.lastMs)
      throw new MotionError("The motion clock must be finite and monotonic");
    const elapsed = (nowMs - this.lastMs) / 1000;
    this.lastMs = nowMs;
    if (this.moving) {
      const admitted = Math.min(elapsed, maxElapsed);
      this.omitted += elapsed - admitted;
      this.remainder += admitted;
      while (this.remainder + tickPrecision >= this.untilTick) {
        const interval = this.untilTick;
        this.step(interval);
        this.untilTick = dt;
        this.remainder -= interval;
        if (this.remainder < tickPrecision || !this.moving) this.remainder = 0;
      }
    }
    for (const [key, support] of this.supports)
      if (support.life.status === "retiring" && support.life.expires <= nowMs)
        this.drop(key, support);
    if (!this.moving) {
      this.remainder = 0;
      this.untilTick = dt;
    }
  }

  private step(seconds: number) {
    for (const s of this.supports.values())
      if (s.life.status !== "retiring")
        for (const body of s.portions) body.drive();
    this.solver.timestep = seconds;
    this.solver.step();
    for (const s of this.supports.values())
      if (s.life.status !== "retiring")
        for (const body of s.portions) body.settle();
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

  private drop(key: K, support: Support) {
    for (const p of support.portions) p.retire();
    this.supports.delete(key);
  }

  discard() {
    for (const [key, support] of this.supports) this.drop(key, support);
    this.remainder = 0;
    this.untilTick = dt;
  }

  private add(key: K, sheet: Sheet) {
    const { cuts, density, follow } = this.properties(key);
    const parts = cut(sheet, cuts);
    const portions: Portion[] = [];
    this.supports.set(key, { sheet, portions, life: { status: "fitted" } });
    for (const part of parts)
      portions.push(new Portion(this.solver, sheet, part, density, follow));
  }

  private remove(key: K, support: Support) {
    if (!support.portions.some((p) => p.dynamic)) {
      this.drop(key, support);
      return;
    }
    support.life = {
      status: "retiring",
      expires: this.lastMs + reclaimMs,
      visible: support.life.status === "fitted",
    };
    for (const p of support.portions) p.release();
  }

  // [LAW:no-ambient-temporal-coupling] Collect physical changes first.
  // Split the tick once under the old forces. New ink or clipping alone
  // is a presentation change and leaves the fixed-step clock undisturbed.
  fit(fit: Fit<K>) {
    this.advance();
    if (fit.kind !== "refit") {
      this.beforeChange();
      this.discard();
      if (fit.kind === "retired") return;
    }
    const changes: Array<() => void> = [];
    for (const [key, support] of this.supports) {
      if (!fit.sheets.has(key) && support.life.status !== "retiring")
        changes.push(() => this.remove(key, support));
    }
    for (const [key, sheet] of fit.sheets) {
      const support = this.supports.get(key);
      if (!support) {
        // A clipped first admission has no measured material yet.
        if (sheet) changes.push(() => this.add(key, sheet));
        continue;
      }
      const previous = support.sheet;
      const target = sheet ?? previous;
      const delta = refit(previous, target);
      const life: Life = { status: sheet ? "fitted" : "clipped" };
      if (delta === "ink" && support.life.status !== "retiring") {
        support.sheet = target;
        support.life = life;
        continue;
      }
      changes.push(() => {
        if (delta === "shape") {
          const shapes = cut(target, this.properties(key).cuts);
          support.portions.forEach((p, i) => p.reshape(target, shapes[i]!));
        }
        for (const p of support.portions) p.retarget(target);
        support.sheet = target;
        support.life = life;
      });
    }
    if (changes.length) {
      this.beforeChange();
      for (const change of changes) change();
    }
    // Old coasting material lies underneath the newly fitted layout.
    // Within the layout the last drawn key wins both paint and picking.
    for (const key of fit.sheets.keys()) {
      const item = this.supports.get(key);
      if (item) {
        this.supports.delete(key);
        this.supports.set(key, item);
      }
    }
  }

  kick(key: K, [u, v]: Vec, impulse: Vec) {
    const support = this.supports.get(key);
    if (support?.life.status !== "fitted")
      throw new MotionError(`No fitted control named ${key}`);
    const point: Vec = [
      u * support.sheet.sizePx[0],
      v * support.sheet.sizePx[1],
    ];
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1))
      throw new MotionError(
        "Expected a material point within [0,1) on both axes",
      );
    if (!impulse.every(Number.isFinite))
      throw new MotionError("Expected a finite impulse");
    // A later piece has greater depth when two faces share a cut edge.
    const body = support.portions.findLast((p) => p.covers(point));
    if (!body) throw new MotionError("The impulse missed the fitted material");
    if (!body.dynamic)
      throw new MotionError("An impulse requires moving material");
    this.advance();
    this.beforeChange();
    body.impulse(point, impulse);
  }

  sample() {
    this.advance();
    const pieces: Array<Piece<K>> = [];
    const materials: Array<MaterialSample<K>> = [];
    for (const [key, support] of this.supports) {
      const { life } = support;
      const { status } = life;
      const fragments = support.portions.map((p) => p.sample(key, status));
      for (const fragment of fragments) pieces.push(fragment.pose);
      if (
        life.status === "fitted" ||
        (life.status === "retiring" && life.visible)
      )
        materials.push({ key, sheet: support.sheet, fragments });
    }
    return {
      materials,
      observation: {
        pieces,
        simulatedSeconds: this.simulated,
        omittedSeconds: this.omitted,
      },
    };
  }

  dispose() {
    this.solver.free();
  }
}
