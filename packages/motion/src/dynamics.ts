import {
  ActiveEvents,
  ActiveHooks,
  RigidBodyDesc,
  RigidBodyType,
  World as Solver,
  type Collider,
  type RigidBody,
  type Vector,
} from "@dimforge/rapier2d-compat";
import {
  MotionError,
  type Contact,
  type Deformation,
  type Exchange,
  type MemberState,
  type Piece,
  type Vec,
} from "./contract.js";
import {
  contains,
  coordinates,
  cut,
  cutArea,
  pixelsPerMetre,
  pointPx,
  refit,
  type Bounds,
  type Cut,
  type Fragment,
  type MaterialFit,
  type MaterialSample,
  type Retired,
} from "./geometry.js";
import { sameExchangeRule } from "./exchange.js";
import { Elastic, type SavedElastic } from "./elastic.js";
import { section } from "./lattice.js";
import { Grips, type Grip, type SavedGrip } from "./grip.js";
import {
  attachClamp,
  dampingPower,
  detachAttachment,
  hasAttachment,
  isAttachmentLive,
  needsClampRelease,
  restoreClampAttachment,
  restoreJointAttachment,
  sameAttachment,
  savedJointHandle,
  syncJointAttachment,
  wakeJoined,
  type Attachment,
  type Clamp,
  type JointAnchor,
} from "./joints.js";
import { driveStep, redistribute } from "./matter.js";
import {
  RuleConflict,
  elasticDrive,
  sameMaterial,
  sameSurface,
  type Anchor,
  type Claims,
  type Connections,
  type Drive,
  type Owner,
  type Population,
  type Connection,
} from "./rules.js";
import {
  Solids,
  footprint,
  touchResolution,
  type SavedSolid,
  type Solid,
} from "./solids.js";
import {
  DissipationBudget,
  Thermal,
  type PortionThermalDescriptor,
  type SavedThermalState,
} from "./thermal.js";
import { PhysicalTime, units, unitsPerSecond } from "./time.js";
import {
  defaultAmbientKelvin,
  defaultMaterial,
  type ContactSurface,
  type ControlPoint,
  type DepositConfig,
  type DepositSample,
  type HeatEdit,
  type Impulse,
  type MaterialProperties,
  type Speed,
  type ThermalSettings,
  type Transfer,
} from "./values.js";

// Contact prediction and Rapier must see the same gravity before and
// after the native world passes through a float32 snapshot.
const gravity = Math.fround(9.81);
const frequency = 19; // angular frequency in rad/s
const damping = 2 * 0.73 * frequency;
const tick = unitsPerSecond / 120;
const tickPrecision = 1e-12;
// Bound the number of dated impacts in a continuous interval. A cascade
// of touching fragments can keep presenting more almost-zero flight times.
// Rapier resolves any remaining contacts together in the final solve.
const maxImpactSplits = 4;
// [LAW:no-ambient-temporal-coupling] Admit at most twelve full ticks after a stalled
// display. Expose the gap separately from simulated time.
const displayLimit = 12 * tick;
type Advance = "display" | "explicit";

// [LAW:domain-language] The host may reclaim a coasting support for
// 180 ms, even when a stalled display admits less time to the solver.
const reclaim = units(180);

// [LAW:one-source-of-truth] A pin owns its trajectory on the physical
// timeline. Rapier integrates the prescribed velocity, but its float32
// pose never decides when the journey ends.
// [LAW:types-are-the-program] Progress is relative: the displacement still
// to travel at departure and the requested speed. The goal is the absolute
// pose where the trip ends. Only the arrival instant is rounded, to the
// timeline, so it never feeds back into the velocity or the next leg.
interface Travel {
  readonly departs: number;
  readonly arrives: number;
  readonly remaining: Vector;
  readonly speed: Speed;
}
interface Pin {
  readonly goal: Vector;
  readonly travel: Travel | undefined;
}

const still: Vector = { x: 0, y: 0 };
// [LAW:domain-language] Removing a drive from mobile material or retiring it
// from layout releases it under gravity, distinct from an unclaimed static fit.
const unconstrained: Drive = { kind: "free" };

function effectiveDrive(drive: Drive | undefined, mobile: boolean) {
  return drive ?? (mobile ? unconstrained : undefined);
}

function sameDrive(a: Drive | undefined, b: Drive | undefined) {
  if (a?.kind !== b?.kind) return false;
  return a?.kind === "drive" && b?.kind === "drive"
    ? a.x === b.x && a.y === b.y
    : true;
}

function initialBody(drive: Drive | undefined) {
  if (!drive) return RigidBodyDesc.fixed();
  return drive.kind === "hold"
    ? RigidBodyDesc.kinematicVelocityBased()
    : RigidBodyDesc.dynamic();
}

/** The displacement a pin has still to travel at this instant. */
function ahead({ travel }: Pin, now: number): Vector {
  if (!travel || now >= travel.arrives) return still;
  const { departs, remaining, speed } = travel;
  const distance = Math.hypot(remaining.x, remaining.y);
  const left = Math.max(
    0,
    1 - (speed * (now - departs)) / unitsPerSecond / distance,
  );
  return { x: remaining.x * left, y: remaining.y * left };
}

function prescribed({ remaining, speed }: Travel): Vector {
  const distance = Math.hypot(remaining.x, remaining.y);
  return {
    x: (remaining.x * speed) / distance,
    y: (remaining.y * speed) / distance,
  };
}

type SavedPortion = SavedRigid | SavedElastic;
interface SavedRigid {
  readonly handle: number;
  readonly shape: Cut;
  readonly mass: number;
  readonly pin: Pin | undefined;
  readonly solid: SavedSolid | undefined;
  readonly grips: readonly SavedGrip[] | undefined;
}

type Redistribution =
  | { shape: Cut; prior: Bounds; drive: Drive | undefined }
  | { flow: Transfer; share: number; mass: number };

type Portion = Rigid | Elastic;
class Rigid {
  readonly body: RigidBody;
  private collider!: Collider;
  private shape: Cut;
  mass: number;
  readonly grips: Grips;
  private pivot: Vec = [0, 0];
  private goal = { x: 0, y: 0 };
  private size: Vec = [0, 0];
  private sizePx: Vec = [0, 0];
  radius = 0;
  private solid?: Solid;
  private pin?: Pin;
  constructor(
    private readonly solver: Solver,
    origin: RigidBody,
    bounds: Bounds,
    initial:
      | SavedRigid
      | {
          shape: Cut;
          offset: Vec | undefined;
          body: RigidBodyDesc;
          density: MaterialProperties["density"];
        },
  ) {
    this.shape = initial.shape;
    this.body =
      "handle" in initial
        ? solver.getRigidBody(initial.handle)
        : solver.createRigidBody(initial.body);
    this.grips = new Grips(
      solver,
      (uv) => this.frame(uv),
      origin,
      () => this.wake(),
      "handle" in initial ? initial.grips : undefined,
    );
    if ("handle" in initial) {
      this.mass = initial.mass;
      this.pin = initial.pin;
      this.collider = this.body.collider(0);
      this.measure(bounds);
      this.target(bounds);
      return;
    }
    const { shape } = initial;
    try {
      this.geometry(bounds, shape);
      this.mass = this.fitMass(bounds, initial);
      this.target(bounds);
      this.seat();
      const [dx, dy] = initial.offset ?? [0, 0];
      if (dx || dy)
        this.moveCentre({ x: this.goal.x + dx, y: this.goal.y + dy });
    } catch (error) {
      this.retire();
      throw error;
    }
  }

  capture(): SavedPortion {
    return {
      handle: this.body.handle,
      shape: this.shape,
      mass: this.mass,
      pin: this.pin,
      solid: this.solid?.capture(),
      grips: this.grips.capture(),
    };
  }

  // [LAW:one-source-of-truth] One Rapier collider owns both mass
  // properties and contact geometry for each rigid piece.
  private geometry(bounds: Bounds, shape: Cut) {
    const { body, solver } = this;
    const desc = footprint(shape, bounds);
    this.solid?.remove();
    this.solid = undefined;
    if (this.collider) solver.removeCollider(this.collider, false);
    this.shape = shape;
    this.collider = solver.createCollider(
      desc
        .setCollisionGroups(0)
        .setActiveHooks(ActiveHooks.FILTER_CONTACT_PAIRS)
        .setActiveEvents(ActiveEvents.CONTACT_FORCE_EVENTS),
      body,
    );
  }

  // [LAW:one-source-of-truth] Density determines the amount on admission.
  // Subsequent fits derive density from that amount, so float32 roundoff in
  // Rapier cannot accumulate as a source of matter.
  private fitMass(
    bounds: Bounds,
    matter: { density: number } | { mass: number },
  ) {
    const { body, collider } = this;
    const area = collider.volume();
    const mass = "mass" in matter ? matter.mass : matter.density * area;
    const density = Math.fround(mass / area);
    if (!(density > 0 && Number.isFinite(density)))
      throw new MotionError("Cannot represent this mass on the fitted area");
    collider.setDensity(density);
    body.recomputeMassPropertiesFromColliders();
    for (const value of [body.mass(), body.principalInertia()])
      if (!(value > 0 && Number.isFinite(value)))
        throw new MotionError("Cannot represent the fitted mass and inertia");
    this.measure(bounds);
    return mass;
  }

  private measure(bounds: Bounds) {
    const { body, shape } = this;
    const [w, h] = bounds.sizePx,
      [a, b] = shape.interval;
    this.sizePx = bounds.sizePx;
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

  // [LAW:one-source-of-truth] Rapier retains applied forces and torques
  // across sleep, so clear any residual follow load when seating at goal.
  private seat() {
    this.clearLoad();
    this.body.setRotation(0, false);
    this.moveCentre(this.goal);
    this.body.sleep();
    this.solid?.invalidate();
  }

  retire() {
    this.grips.clear();
    wakeJoined(this.solver, this.body, this.solid);
    this.solid?.remove();
    this.solver.removeRigidBody(this.body);
  }

  expose<K>(solids: Solids<K>, key: K, surface?: ContactSurface | SavedSolid) {
    this.solid = solids.expose(
      this.solid,
      key,
      this.body,
      this.collider,
      this.shape.interval,
      this,
      surface,
    );
  }

  get physicalArea(): number {
    return cutArea(this.shape);
  }

  get interval() {
    return this.shape.interval;
  }

  frame(uv: Vec) {
    return {
      body: this.body,
      local: coordinates(
        pointPx(uv, this.sizePx),
        this.sizePx,
        this.shape.interval,
      ),
    };
  }

  private motion() {
    const { body } = this;
    const { x, y } = body.linvel();
    return {
      mass: this.mass,
      inertia: body.principalInertia(),
      velocity: [x, y] as const,
      spin: body.angvel(),
    };
  }

  // [LAW:single-enforcer] Both transformations use the same balance.
  // A pin can prescribe a different velocity at the instant of reflow.
  redistribute(bounds: Bounds, change: Redistribution, now: number) {
    const { body } = this;
    const before = this.motion();
    const centre = body.worldCom();
    if ("shape" in change) {
      this.geometry(bounds, change.shape);
      this.fitMass(bounds, this);
      if (this.dynamic) this.moveCentre(centre);
      this.retarget(change.prior, bounds, change.drive, now);
    } else {
      if (change.flow.remove?.mass === "all") this.grips.clear();
      this.mass = this.fitMass(bounds, change);
      this.moveCentre(centre);
      this.target(bounds);
    }
    const { velocity, spin, balance } = redistribute(
      before,
      this.motion(),
      this.dynamic,
      "flow" in change ? change : undefined,
    );
    if (this.dynamic) {
      body.setLinvel({ x: velocity[0], y: velocity[1] }, false);
      body.setAngvel(spin, false);
      this.grips.refit((at) => this.covers(at));
      this.wake();
      this.solid?.wakeNeighbors();
    }
    this.solid?.invalidate();
    return balance;
  }

  // [LAW:one-source-of-truth] A pin tracks the body's origin. Reshaping
  // asymmetric material can shift its centre of mass inside that frame.
  // Subtract in pixels first, so the trip's length is the layout's own.
  private displacement(prior: Bounds, next: Bounds) {
    const { interval } = this.shape;
    const [u0, v0] = coordinates([0, 0], prior.sizePx, interval);
    const [u1, v1] = coordinates([0, 0], next.sizePx, interval);
    return {
      x: (next.originPx[0] - prior.originPx[0]) / pixelsPerMetre - (u1 - u0),
      y: (next.originPx[1] - prior.originPx[1]) / pixelsPerMetre - (v1 - v0),
    };
  }

  retarget(
    prior: Bounds,
    bounds: Bounds,
    drive: Drive | undefined,
    now: number,
  ) {
    this.target(bounds);
    if (this.pin && drive?.kind === "hold")
      this.movePin(drive.speed, now, this.displacement(prior, bounds));
    else if (this.dynamic) this.wake();
    else {
      const was = this.body.translation();
      this.solid?.wakeNeighbors();
      this.seat();
      const placed = this.body.translation();
      // [LAW:one-source-of-truth] [LAW:no-ambient-temporal-coupling] Moving a
      // fixed anchor changes the load of every connection on it and can place
      // its collider onto a sleeping neighbor absent from pre-move contact pairs.
      if (placed.x !== was.x || placed.y !== was.y) {
        this.solid?.repositioned();
        wakeJoined(this.solver, this.body);
      }
    }
  }

  // [LAW:domain-language] A pin holds the pose it acquired. Reflow carries
  // the pin by the layout displacement, without a one-tick teleport. A new
  // trip departs from where the prescribed one has reached at this instant.
  movePin(speed: Speed, now: number, shift: Vector = still) {
    if (!this.pin) return;
    const { goal } = this.pin;
    const left = ahead(this.pin, now);
    const remaining = { x: left.x + shift.x, y: left.y + shift.y };
    const to = { x: goal.x + shift.x, y: goal.y + shift.y };
    const arrives =
      now +
      Math.round(
        (Math.hypot(remaining.x, remaining.y) / speed) * unitsPerSecond,
      );
    if (arrives === now) {
      const moved =
        this.pin.travel !== undefined || to.x !== goal.x || to.y !== goal.y;
      this.rest(to);
      // [LAW:no-ambient-temporal-coupling] An instantaneous pin step displaces
      // its joint anchors and collider without an intervening solver step, so
      // wake prior neighbors, attached loads, and newly overlapped sleepers.
      if (moved) {
        this.solid?.repositioned();
        wakeJoined(this.solver, this.body, this.solid);
      }
      return;
    }
    const travel = { departs: now, arrives, remaining, speed };
    this.pin = { goal: to, travel };
    this.body.setLinvel(prescribed(travel), false);
    this.body.wakeUp();
    wakeJoined(this.solver, this.body, this.solid);
  }

  /** The instant on the physical timeline when the current trip ends. */
  get arrival() {
    return this.pin?.travel?.arrives ?? Infinity;
  }

  arrive(now: number) {
    if (this.pin?.travel?.arrives === now) this.rest(this.pin.goal);
  }

  // The prescribed trajectory ends here even if the float32 pose
  // accumulated a small integration error along the way.
  private rest(goal: Vector) {
    this.pin = { goal, travel: undefined };
    this.body.setTranslation(goal, false);
    this.body.setLinvel({ x: 0, y: 0 }, false);
    this.solid?.invalidate();
  }

  // [LAW:domain-language] The damping belongs to the drive. A released
  // body keeps its linear and angular momentum, even while still bound.
  // [LAW:one-source-of-truth] Rapier retains continuous forces across steps
  // and snapshot restores; write or clear them only when the load changes.
  driveWith(drive: Drive, wake = true) {
    const { body } = this;
    const enabled = drive.kind === "follow";
    if (drive.kind === "hold") {
      this.grips.clear();
      const { x, y } = body.translation();
      this.pin = { goal: { x, y }, travel: undefined };
      body.setBodyType(RigidBodyType.KinematicVelocityBased, false);
      body.setAngvel(0, false);
      body.setLinvel({ x: 0, y: 0 }, false);
    } else if (!this.dynamic) {
      this.pin = undefined;
      body.setBodyType(RigidBodyType.Dynamic, false);
      body.recomputeMassPropertiesFromColliders();
    }
    // A layout support carries the weight even on the first step after
    // contact wakes it, before its drive has run again.
    body.setGravityScale(enabled ? 0 : 1, false);
    body.setLinearDamping(enabled ? damping : 0);
    body.setAngularDamping(enabled ? damping : 0);
    // Rapier retains applied forces across steps. A removed drive has no
    // next visit in which to withdraw its load.
    this.clearLoad();
    if (drive.kind === "drive")
      body.addForce({ x: drive.x, y: drive.y }, false);
    this.solid?.invalidate();
    if (wake) wakeJoined(this.solver, this.body, this.solid);
  }

  /** A joint bears this body, so it may rest wherever its loads balance. */
  get held() {
    // [LAW:one-source-of-truth] Query Rapier directly for any attached
    // impulse joint (including grips) or soft-body particle clamp.
    return hasAttachment(this.solver, this.body);
  }

  // Rapier wakes the rest of a dynamic island in the solve. The host
  // only needs an awake endpoint to schedule that first step.
  wake() {
    if (this.dynamic) this.body.wakeUp();
  }

  push([x, y]: Impulse, totalMass: number) {
    const share = this.mass / totalMass;
    this.body.applyImpulse({ x: x * share, y: y * share }, false);
    this.wake();
  }

  covers(uv: Vec) {
    return contains(this.shape.uv, uv);
  }

  impulse(uv: Vec, [jx, jy]: Impulse) {
    const [px, py] = pointPx(uv, this.sizePx);
    const dx = (px - this.pivot[0]) / pixelsPerMetre,
      dy = (py - this.pivot[1]) / pixelsPerMetre;
    const { body } = this;
    const { x, y } = body.worldCom(),
      c = Math.cos(body.rotation()),
      s = Math.sin(body.rotation());
    body.applyImpulseAtPoint(
      { x: jx, y: jy },
      { x: x + dx * c - dy * s, y: y + dx * s + dy * c },
      false,
    );
    this.wake();
  }

  /** Forces, impulses, springs and grips move this material. */
  get dynamic() {
    return this.body.isDynamic();
  }

  /** The material has motion of its own, prescribed or dynamic. */
  get mobile() {
    return !this.body.isFixed();
  }

  get moving() {
    if (this.pin) return this.pin.travel !== undefined;
    return this.dynamic && !this.body.isSleeping();
  }

  // [LAW:single-enforcer] One drive owns the body's applied load. Clear
  // it on replacement as well as before rebuilding it for a step. The
  // solver owns joint and pointer loads independently.
  private clearLoad() {
    this.body.resetForces(false);
    this.body.resetTorques(false);
  }

  // [LAW:one-source-of-truth] Read the retained force Rapier actually
  // integrates and measure work over the accepted displacement, including
  // a step shortened by contact.
  drive() {
    return driveStep(
      this.body.userForce(),
      () => this.body.worldCom(),
      () => this.wake(),
    );
  }

  follow() {
    if (!this.moving) return;
    this.clearLoad();
    const body = this.body;
    const { x, y } = body.worldCom();
    const k = body.mass() * frequency ** 2;
    // Under load, Rapier sleeps at the constrained
    // equilibrium. Otherwise keep driving until we can seat exactly at goal.
    body.addForce(
      {
        x: k * (this.goal.x - x),
        y: k * (this.goal.y - y),
      },
      !this.held && !this.solid,
    );
    body.addTorque(
      -body.principalInertia() * frequency ** 2 * body.rotation(),
      false,
    );
  }

  settle() {
    if (!this.moving || this.held) return;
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
    const pos = body.worldCom();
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
        ...this.motion(),
      },
    };
  }
}

function totalMass(portions: readonly Portion[]) {
  return portions.reduce((sum, p) => sum + p.mass, 0);
}

// [LAW:domain-language] Resolved material anchor attached to a live portion
// and its rigid-body frame, aligned with the public Anchor<K> vocabulary.
interface AttachedAnchor<K> extends JointAnchor {
  readonly key: K;
  readonly portion: Portion;
}
type AttachedAnchors<K> = readonly [AttachedAnchor<K>, AttachedAnchor<K>];

// [LAW:types-are-the-program] Where one declared end of a connection lies.
// Unmeasured, coasting and expired material awaits. Measured material with
// nothing under the point misses it. Only an attached anchor can bear a joint.
type Reach<K> =
  | {
      readonly kind: "attached";
      readonly anchor: AttachedAnchor<K>;
    }
  | { readonly kind: "awaiting" | "missing" };

interface Planned<K> {
  readonly owner: Owner;
  readonly pair: string;
  readonly connection: Connection<K>;
  readonly reach: readonly [Reach<K>, Reach<K>];
}

// [LAW:one-source-of-truth] Rapier's snapshot already stores every joint's
// bodies, local anchors, motors, limits, and soft-body particle attachments;
// Motion persists only the handle binding each rule key to its ImpulseJoint.
interface SavedJoint {
  readonly owner: Owner;
  readonly pair: string;
  readonly handle: number;
}

// [LAW:one-source-of-truth] A weld holds material, including the whole
// selected cross section. Holding only its average frame would permit
// internal stretch at the support and spurious elastic work.
function clamping<K>(
  connection: Connection<K>,
  anchors: AttachedAnchors<K>,
): Clamp | undefined {
  if (connection.joint.kind !== "weld") return;
  const i = anchors[0].portion instanceof Elastic ? 0 : 1;
  const strip = anchors[i].portion;
  if (!(strip instanceof Elastic)) return;
  const support = anchors[1 - i]!.portion;
  if (support instanceof Elastic)
    throw new MotionError("An elastic weld needs a rigid support");
  return {
    strip: strip.soft,
    particles: section(connection.ends[i].at[0]),
    support: support.body,
  };
}

// [LAW:types-are-the-program] A key can precede its first measurement.
// Only measured material can coast. Only the coasting state has a deadline.
interface Material<S extends Bounds, P = Portion> {
  readonly admission: symbol;
  properties: MaterialProperties;
  readonly sheet: S;
  readonly portions: P[];
}
type Attached<S extends Bounds, P = Portion> = Material<S, P> & {
  readonly status: "fitted" | "clipped";
};
type Entry<S extends Bounds, P = Portion> =
  | { readonly status: "unmeasured" }
  | Attached<S, P>
  | (Material<S, P> & {
      readonly status: "retiring";
      readonly expires: number;
      readonly from: Attached<S, P>["status"];
    });

export interface Snapshot<K, S extends Bounds = Bounds> {
  readonly byteLength: number;
  readonly open: (now?: number) => Dynamics<K, S>;
}

function sameThermalSettings(
  a: ThermalSettings | undefined,
  b: ThermalSettings | undefined,
) {
  return (
    a?.specificHeat === b?.specificHeat &&
    a?.kelvin === b?.kelvin &&
    a?.conductance === b?.conductance &&
    a?.convection === b?.convection &&
    a?.emissivity === b?.emissivity
  );
}

function sameThermalClaims<K>(a: Claims<K>, b: Claims<K>): boolean {
  if (a.ambient !== b.ambient) return false;
  if (a.thermals.size !== b.thermals.size) return false;
  for (const [k, settings] of a.thermals)
    if (!sameThermalSettings(settings, b.thermals.get(k))) return false;
  if (a.populations.size !== b.populations.size) return false;
  for (const pop of a.populations.keys())
    if (!b.populations.has(pop)) return false;
  if (a.populationThermals.size !== b.populationThermals.size) return false;
  for (const [pop, settings] of a.populationThermals)
    if (!sameThermalSettings(settings, b.populationThermals.get(pop)))
      return false;
  if (a.exchanges.length !== b.exchanges.length) return false;
  for (let i = 0; i < a.exchanges.length; i++) {
    if (!sameExchangeRule(a.exchanges[i]!, b.exchanges[i]!)) return false;
  }
  return true;
}

export class Dynamics<K, S extends Bounds = Bounds> {
  private readonly solver: Solver;
  private readonly solids: Solids<K>;
  private readonly thermal: Thermal<K>;
  private readonly origin: RigidBody;
  private entries = new Map<K, Entry<S>>();
  private exchanges: Array<Exchange<K>>;
  private elasticWork: number;
  private driveWork: number;
  private dampingLoss: number;
  private date = new PhysicalTime();
  private hostMs = 0;
  private processed = 0;
  private remainder = 0;
  private untilTick = tick;
  private simulated = 0;
  private omitted = 0;

  private claims: Claims<K> = {
    offsets: new Map(),
    drives: new Map(),
    solids: new Map(),
    grabs: new Set(),
    materials: new Map(),
    connections: new Map(),
    ambient: defaultAmbientKelvin,
    thermals: new Map(),
    populations: new Map(),
    populationThermals: new Map(),
    exchanges: [],
  };
  private links = new Map<Owner, Map<string, Attachment>>();
  private pauses = 0;

  constructor(saved?: {
    bytes: Uint8Array;
    origin: number;
    pending: ReadonlyArray<Contact<K>>;
    exchanges: ReadonlyArray<Exchange<K>>;
    elasticWork: number;
    driveWork: number;
    dampingLoss: number;
    thermal: SavedThermalState<K>;
  }) {
    this.solver = saved
      ? Solver.restoreSnapshot(saved.bytes)
      : new Solver({ x: 0, y: gravity });
    this.solids = new Solids<K>(this.solver, saved?.pending);
    this.thermal = new Thermal<K>(this.solids, saved?.thermal);
    this.exchanges = saved?.exchanges.slice() ?? [];
    this.elasticWork = saved?.elasticWork ?? 0;
    this.driveWork = saved?.driveWork ?? 0;
    this.dampingLoss = saved?.dampingLoss ?? 0;
    this.origin = saved
      ? this.solver.getRigidBody(saved.origin)
      : this.solver.createRigidBody(RigidBodyDesc.fixed());
  }

  private thermalPortions(
    instant?: number,
  ): Array<PortionThermalDescriptor<K>> {
    const out: Array<PortionThermalDescriptor<K>> = [];
    for (const [key, entry] of this.entries) {
      if (
        entry.status === "unmeasured" ||
        (entry.status === "retiring" &&
          instant !== undefined &&
          entry.expires <= instant)
      )
        continue;
      for (const p of entry.portions) {
        out.push({
          admission: entry.admission,
          key,
          status: entry.status,
          interval: p.interval,
          mass: p.mass,
          area: p.physicalArea,
        });
      }
    }
    return out;
  }

  capture(at = this.hostMs): Snapshot<K, S> {
    // [LAW:decomposition] Rapier saves the interacting bodies and their
    // constraints. Keep only values and handles to reconnect Motion to them.
    const entries = new Map<K, Entry<S, SavedPortion>>();
    for (const [key, entry] of this.entries)
      entries.set(
        key,
        entry.status === "unmeasured"
          ? entry
          : {
              ...entry,
              portions: entry.portions.map((p) => p.capture()),
            },
      );
    const saved = {
      bytes: this.solver.takeSnapshot(),
      origin: this.origin.handle,
      pending: this.solids.contacts.capture(),
      exchanges: this.exchanges.slice(),
      elasticWork: this.elasticWork,
      driveWork: this.driveWork,
      dampingLoss: this.dampingLoss,
      thermal: this.thermal.capture(),
    };
    const thermalBytes = this.thermal.byteLength;
    const joints: SavedJoint[] = [];
    for (const [owner, owned] of this.links)
      for (const [pair, link] of owned) {
        const handle = savedJointHandle(link);
        if (handle !== undefined) joints.push({ owner, pair, handle });
      }
    const {
      offsets,
      drives,
      grabs,
      materials,
      solids,
      connections,
      ambient,
      thermals,
      populations,
      populationThermals,
      exchanges: exchangeRules,
    } = this.claims;
    const {
      date,
      processed,
      remainder,
      untilTick,
      simulated,
      omitted,
      pauses,
    } = this;
    return Object.freeze({
      byteLength: saved.bytes.byteLength + thermalBytes,
      open(now?: number) {
        const next = new Dynamics<K, S>(saved);
        try {
          next.claims = {
            offsets,
            drives,
            grabs,
            materials,
            solids,
            connections,
            ambient,
            thermals,
            populations,
            populationThermals,
            exchanges: exchangeRules,
          };
          // [LAW:no-ambient-temporal-coupling] An edit keeps the live clock.
          // A restore anchors it at the saved instant. Both still owe the
          // solver the interval since its last display or input.
          next.date = now === undefined ? date : date.rebase(at, now);
          next.hostMs = now ?? at;
          next.processed = processed;
          next.remainder = remainder;
          next.untilTick = untilTick;
          next.simulated = simulated;
          next.omitted = omitted;
          next.pauses = pauses;
          for (const [key, entry] of entries) next.reconnect(key, entry);
          next.relink(joints);
          next.thermal.restoreSaved(
            saved.thermal,
            next.claims,
            next.thermalPortions(),
          );
          return next;
        } catch (error) {
          next.dispose();
          throw error;
        }
      },
    });
  }

  get suspended() {
    return this.pauses > 0;
  }

  pause(now: number) {
    this.elapse(now);
    this.pauses++;
  }

  resume(now: number) {
    this.elapse(now);
    this.pauses--;
  }

  configure(now: number, next: Claims<K>) {
    const wasSimulated = this.simulated;
    const wasActive = this.active;
    const instant = this.date.at(now);
    const thermalConflict = this.thermal.validateClaims(
      next,
      this.thermalPortions(instant),
    );
    if (thermalConflict)
      throw new RuleConflict(thermalConflict.key, thermalConflict.message);
    const changed: Array<() => void> = [];
    let driveChanged = false;
    for (const [key, entry] of this.entries) {
      if (
        entry.status === "unmeasured" ||
        (entry.status === "retiring" && entry.expires <= instant)
      )
        continue;
      // [LAW:one-source-of-truth] Material belongs to the admitted support
      // through refits and reclaim. A rule cannot silently recut it.
      const proposal = next.materials.get(key);
      if (proposal && !sameMaterial(proposal, entry.properties)) {
        throw new RuleConflict(
          String(key),
          `Cannot redefine live material on ${key}`,
        );
      }
      const part = entry.portions[0];
      const nextDrive = next.drives.get(key);
      if (part instanceof Elastic) {
        if (nextDrive) elasticDrive(key, nextDrive);
        if (
          proposal?.elastic &&
          proposal.elastic.modulus !== entry.properties.elastic?.modulus
        ) {
          const tune = part.retune(proposal.elastic);
          changed.push(() => {
            this.elasticWork += tune();
            entry.properties = proposal;
          });
        }
      }
      if (entry.status === "retiring") continue;
      const mobile = entry.portions.some((p) => p.mobile);
      const drive = effectiveDrive(nextDrive, mobile),
        old = effectiveDrive(this.claims.drives.get(key), mobile);
      if (!sameDrive(drive, old)) {
        driveChanged = true;
        changed.push(() => this.applyDrive(key, entry.portions, drive!));
      } else if (
        drive?.kind === "hold" &&
        old?.kind === "hold" &&
        drive.speed !== old.speed &&
        entry.portions.some((p) => p.moving)
      ) {
        // [LAW:one-source-of-truth] A still pin reads the speed from its
        // claim at the next refit. Only travel in progress needs retiming.
        changed.push(() =>
          entry.portions.forEach((p) => {
            if (p instanceof Rigid) p.movePin(drive.speed, this.simulated);
          }),
        );
      }
      const surface = next.solids.get(key),
        prior = this.claims.solids.get(key);
      if (entry.status === "fitted" && !sameSurface(surface, prior))
        changed.push(() =>
          entry.portions.forEach((p) => p.expose(this.solids, key, surface)),
        );
    }
    // [LAW:no-ambient-temporal-coupling] Resolve every connection before
    // any physical effect. A refused change keeps its grips, time and joints.
    const plan = this.plan(next.connections);
    for (const { owner, pair, connection, reach } of plan)
      for (const [i, end] of reach.entries())
        if (
          end.kind === "missing" &&
          !this.claims.connections.get(owner)?.has(pair)
        ) {
          const { key } = connection.ends[i]!;
          throw new RuleConflict(
            String(key),
            `A connection point misses the material of ${key}`,
          );
        }
    const joints = this.joints(plan);
    const thermalInputChanged = !sameThermalClaims(this.claims, next);
    const released = this.withdraw(now, (key) => next.grabs.has(key));
    // [LAW:no-ambient-temporal-coupling] A connection or thermal coupling is a
    // physical input: the old rates act up to this instant, as a changed drive does.
    const physical =
      changed.length > 0 || this.relinks(joints) || thermalInputChanged;
    if (physical && !released) this.change(now);
    for (const apply of changed) apply();
    this.solids.wakeOverlaps();
    const priorConnections = this.claims.connections;
    this.claims = next;
    this.connect(joints, priorConnections);
    const thermalChanged = this.thermal.sync(
      this.claims,
      this.thermalPortions(),
    );
    const progressed =
      this.simulated !== wasSimulated || this.active !== wasActive;
    return (
      released ||
      driveChanged ||
      thermalChanged ||
      progressed ||
      (physical && this.active)
    );
  }

  // [LAW:parse-dont-validate] A connection point on attached material must
  // land on it, as a strike must. Unmeasured or coasting material answers
  // no end, which suspends the connection until it returns.
  private endpoint({ key, at }: Anchor<K>): Reach<K> {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" && entry?.status !== "clipped")
      return { kind: "awaiting" };
    // A later piece has greater depth when two faces share a cut edge.
    const portion = entry.portions.findLast((p) => p.covers(at));
    if (!portion) return { kind: "missing" };
    const frame = portion.frame(at);
    return {
      kind: "attached",
      anchor: { key, portion, ...frame },
    };
  }

  private plan(connections: Connections<K>): Array<Planned<K>> {
    return Array.from(connections, ([owner, owned]) =>
      Array.from(owned, ([pair, connection]) => {
        const [a, b] = connection.ends;
        const reach = [this.endpoint(a), this.endpoint(b)] as const;
        return { owner, pair, connection, reach };
      }),
    ).flat();
  }

  // [LAW:dataflow-not-control-flow] The joints follow from the installed
  // connections and the attached material, whatever changed either. Both
  // anchors on one rigid piece exert only internal force, so need no joint.
  private joints(plan: ReadonlyArray<Planned<K>>) {
    const joints: Array<
      Planned<K> & { anchors: AttachedAnchors<K>; clamp: Clamp | undefined }
    > = [];
    const clamped = new Map<number, Set<number>>();
    for (const entry of plan) {
      const [a, b] = entry.reach;
      if (a.kind !== "attached" || b.kind !== "attached") continue;
      const anchors = [a.anchor, b.anchor] as const;
      const clamp = clamping(entry.connection, anchors);
      if (a.anchor.body.handle === b.anchor.body.handle) continue;
      if (clamp) {
        const used = clamped.get(clamp.strip.handle) ?? new Set<number>();
        const id = clamp.particles[0]!;
        if (used.has(id))
          throw new MotionError("A cross section can only be welded once");
        used.add(id);
        clamped.set(clamp.strip.handle, used);
      }
      joints.push({ ...entry, anchors, clamp });
    }
    return joints;
  }

  private relinks(joints: ReturnType<typeof this.joints>) {
    let kept = 0;
    for (const { owner, pair, connection, anchors, clamp } of joints) {
      const prior = this.links.get(owner)?.get(pair);
      const priorRule = this.claims.connections.get(owner)?.get(pair);
      if (
        !prior ||
        !priorRule ||
        !sameAttachment(
          prior,
          priorRule.joint,
          connection.joint,
          anchors[0],
          anchors[1],
          clamp,
        )
      )
        return true;
      kept++;
    }
    let live = 0;
    for (const owned of this.links.values())
      for (const link of owned.values()) if (isAttachmentLive(link)) live++;
    return live !== kept;
  }

  private connect(
    joints = this.joints(this.plan(this.claims.connections)),
    priorConnections = this.claims.connections,
  ) {
    const planned = new Map<Owner, Map<string, Clamp | undefined>>();
    for (const { owner, pair, clamp } of joints) {
      const pairs = planned.get(owner) ?? new Map<string, Clamp | undefined>();
      pairs.set(pair, clamp);
      planned.set(owner, pairs);
    }
    // [LAW:no-ambient-temporal-coupling] Release removed rules and changed
    // particle clamps before installing or handing off any successor.
    for (const [owner, owned] of this.links) {
      const keep = planned.get(owner);
      for (const [pair, link] of owned) {
        if (keep?.has(pair) && !needsClampRelease(link, keep.get(pair)))
          continue;
        detachAttachment(this.solver, link);
        owned.delete(pair);
      }
      if (!owned.size) this.links.delete(owner);
    }
    const next = new Map<Owner, Map<string, Attachment>>();
    for (const { owner, pair, connection, anchors, clamp } of joints) {
      const prior = this.links.get(owner)?.get(pair);
      let owned = next.get(owner);
      if (!owned) {
        owned = new Map();
        next.set(owner, owned);
      }
      const priorJoint = priorConnections.get(owner)?.get(pair)?.joint;
      owned.set(
        pair,
        clamp
          ? (prior ?? attachClamp(this.solver, clamp))
          : syncJointAttachment(
              this.solver,
              prior,
              priorJoint,
              connection.joint,
              anchors[0],
              anchors[1],
            ),
      );
    }
    this.links = next;
  }

  private bindLink(owner: Owner, pair: string, link: Attachment) {
    let owned = this.links.get(owner);
    if (!owned) {
      owned = new Map();
      this.links.set(owner, owned);
    }
    owned.set(pair, link);
  }

  private relink(savedJoints: readonly SavedJoint[]) {
    for (const { owner, pair, handle } of savedJoints)
      this.bindLink(
        owner,
        pair,
        restoreJointAttachment(this.solver, handle, pair),
      );
    for (const [owner, rules] of this.claims.connections) {
      for (const [pair, connection] of rules) {
        if (
          connection.joint.kind !== "weld" ||
          this.links.get(owner)?.has(pair)
        )
          continue;
        const [a, b] = [
          this.endpoint(connection.ends[0]),
          this.endpoint(connection.ends[1]),
        ];
        if (a.kind !== "attached" || b.kind !== "attached") continue;
        const clamp = clamping(connection, [a.anchor, b.anchor]);
        if (clamp)
          this.bindLink(owner, pair, restoreClampAttachment(clamp, pair));
      }
    }
  }

  private grabbable(key: K, portion: number) {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" || !this.claims.grabs.has(key)) return;
    // [LAW:one-source-of-truth] At a shared cut the frontmost hit owns
    // the press. Coordinates alone cannot identify the moving portion.
    const body = entry.portions.find((p) => p.interval[0] === portion);
    return body?.dynamic ? body : undefined;
  }

  // [LAW:parse-dont-validate] A material point already lies on its portion.
  // Asking the portion's coverage again would be a second, rounder answer.
  pick(
    { key, portion, uv }: { key: K; portion: number; uv: Vec },
    id?: symbol,
  ): Grip | undefined {
    const body = this.grabbable(key, portion);
    return body?.grips.pick(uv, (now) => this.change(now), id);
  }

  grip(key: K, portion: number, id: symbol): Grip | undefined {
    return this.grabbable(key, portion)?.grips.get(id, (now) =>
      this.change(now),
    );
  }

  heldGrips(): ReadonlySet<symbol> {
    const held = new Set<symbol>();
    for (const entry of this.entries.values())
      if (entry.status === "fitted")
        for (const { grips } of entry.portions) grips.collectHeld(held);
    return held;
  }

  private withdraw(now: number, keep: (key: K) => boolean) {
    let changed = false;
    for (const key of this.claims.grabs) {
      if (keep(key)) continue;
      const entry = this.entries.get(key);
      if (entry?.status !== "fitted") continue;
      for (const { grips } of entry.portions) {
        if (!changed && grips.held) {
          this.change(now);
          changed = true;
        }
        grips.clear();
      }
    }
    return changed;
  }

  get moving() {
    for (const entry of this.entries.values())
      if (entry.status !== "unmeasured" && entry.portions.some((p) => p.moving))
        return true;
    return false;
  }

  get active() {
    return this.moving || this.thermal.active;
  }

  // [LAW:no-ambient-temporal-coupling] Each input advances the old forces to
  // the host's current tick before the solver changes its material or goal.
  elapse(nowMs: number, mode: Advance = "display") {
    const instant = this.date.at(nowMs);
    this.hostMs = nowMs;
    const elapsed = instant - this.processed;
    const limit = mode === "display" ? displayLimit : elapsed;
    const admitted = this.suspended ? 0 : Math.min(elapsed, limit);
    if (this.active) this.omitted += elapsed - admitted;

    // [LAW:no-ambient-temporal-coupling] A coasting body may be the last
    // thing keeping the solver awake. Stop at its deadline even if the next
    // sample is much later. The entire display shares one catch-up budget.
    const end = this.processed + admitted;
    let deadline = this.retireThrough(this.processed);
    while (deadline <= end) {
      this.advanceTo(deadline);
      deadline = this.retireThrough(deadline);
    }
    this.advanceTo(end);
    if (deadline <= instant) this.retireThrough(instant);
    this.processed = instant;
    if (!this.active) {
      this.remainder = 0;
      this.untilTick = tick;
    }
  }

  private advanceTo(instant: number) {
    this.remainder += instant - this.processed;
    this.processed = instant;
    while (this.remainder >= this.untilTick && this.active) {
      this.step(this.untilTick);
      this.remainder -= this.untilTick;
      this.untilTick = tick;
    }
  }

  private retireThrough(instant: number) {
    let next = Infinity;
    let expiredAny = false;
    for (const [key, entry] of this.entries) {
      if (entry.status !== "retiring") continue;
      if (entry.expires > instant) {
        next = Math.min(next, entry.expires);
        continue;
      }
      for (const p of entry.portions) p.retire();
      this.entries.delete(key);
      expiredAny = true;
    }
    if (expiredAny) this.thermal.sync(this.claims, this.thermalPortions());
    return next;
  }

  // [LAW:single-enforcer] One boundary distributes a control's drive across
  // its portions by mass whenever a load is admitted, changed, retired or reclaimed.
  private applyDrive(
    key: K,
    portions: readonly Portion[],
    drive: Drive,
    wake = true,
  ) {
    const total = drive.kind === "drive" ? totalMass(portions) : 0;
    for (const p of portions) {
      const scaled: Drive =
        drive.kind === "drive"
          ? {
              kind: "drive",
              x: (drive.x * p.mass) / total,
              y: (drive.y * p.mass) / total,
            }
          : drive;
      if (p instanceof Elastic) p.driveWith(elasticDrive(key, scaled), wake);
      else p.driveWith(scaled, wake);
    }
  }

  // [LAW:single-enforcer] Only current claims on attached portions supply
  // a drive or seat a body. A released body remains in the same solver.
  private driven(visit: (portions: readonly Portion[], drive: Drive) => void) {
    for (const [key, drive] of this.claims.drives) {
      const entry = this.entries.get(key);
      if (entry?.status === "fitted" || entry?.status === "clipped")
        visit(entry.portions, drive);
    }
  }

  // [LAW:one-source-of-truth] A pin arrives at an instant of the integer
  // timeline, so split the interval there. Contacts subdivide only within
  // a segment, in seconds.
  private step(interval: number) {
    const end = this.simulated + interval;
    while (this.simulated < end) {
      let next = end;
      this.driven((portions, drive) => {
        if (drive.kind === "hold")
          for (const body of portions)
            if (body instanceof Rigid) next = Math.min(next, body.arrival);
      });
      this.integrate(this.simulated, next - this.simulated);
      this.simulated = next;
      const poseBeforeArrive = this.solids.poseVersion;
      this.driven((portions, drive) => {
        if (drive.kind === "hold")
          for (const body of portions)
            if (body instanceof Rigid) body.arrive(next);
      });
      if (this.solids.poseVersion !== poseBeforeArrive)
        this.thermal.onPoseChanged();
    }
  }

  private hasDampingContributors(): boolean {
    if (this.solver.softBodies.len() > 0) return true;
    for (const [owner, owned] of this.links) {
      const rules = this.claims.connections.get(owner)!;
      for (const pair of owned.keys()) {
        const { joint } = rules.get(pair)!;
        if ("damping" in joint && joint.damping > 0) return true;
      }
    }
    return false;
  }

  private dampingSources() {
    const sources: Array<{
      readonly kind: "deformation" | "damping";
      readonly targets: ReadonlyArray<{
        readonly key: K;
        readonly interval: Vec;
      }>;
      readonly readPower: () => number;
    }> = [];
    for (const [key, entry] of this.entries) {
      if (entry.status === "unmeasured") continue;
      for (const p of entry.portions) {
        if (p instanceof Elastic) {
          sources.push({
            kind: "deformation",
            targets: [{ key, interval: p.interval }],
            readPower: () => p.dragPower(),
          });
        }
      }
    }
    for (const [owner, owned] of this.links) {
      const rules = this.claims.connections.get(owner)!;
      for (const [pair, link] of owned) {
        const connection = rules.get(pair)!;
        if (!("damping" in connection.joint) || !connection.joint.damping)
          continue;
        const targets: Array<{ readonly key: K; readonly interval: Vec }> = [];
        for (const anchor of connection.ends) {
          const entry = this.entries.get(anchor.key)!;
          if (entry.status === "unmeasured") continue;
          const portion = entry.portions.findLast((p) => p.covers(anchor.at))!;
          targets.push({ key: anchor.key, interval: portion.interval });
        }
        const joint = connection.joint;
        sources.push({
          kind: "damping",
          targets,
          readPower: () => dampingPower(joint, link),
        });
      }
    }
    return sources;
  }

  private integrate(start: number, interval: number) {
    let remaining = interval / unitsPerSecond;
    let time = start / unitsPerSecond;
    if (!this.moving) {
      if (this.thermal.active) this.thermal.step(remaining);
      return;
    }
    let splits = 0;
    while (remaining > tickPrecision) {
      if (!this.moving) {
        if (this.thermal.active) this.thermal.step(remaining);
        break;
      }
      const work: Array<(elapsed: number) => number> = [];
      this.driven((portions, drive) => {
        if (drive.kind === "follow")
          for (const body of portions) if (body instanceof Rigid) body.follow();
        if (drive.kind === "drive") {
          const total = totalMass(portions);
          for (const body of portions) {
            const sample =
              body instanceof Elastic
                ? body.drive({
                    x: (drive.x * body.mass) / total,
                    y: (drive.y * body.mass) / total,
                  })
                : body.drive();
            if (sample) work.push(sample);
          }
        }
      });
      const sources = this.hasDampingContributors()
        ? this.dampingSources()
        : undefined;
      const beforePowers = sources?.map((s) => s.readPower());
      const { elapsed, contacts: stepContacts } = this.solids.step(
        time,
        remaining,
        splits++ < maxImpactSplits,
      );
      for (const cost of work) this.driveWork += cost(elapsed);
      if (sources && beforePowers) {
        for (const [index, source] of sources.entries()) {
          const loss =
            ((beforePowers[index]! + source.readPower()) * elapsed) / 2;
          this.dampingLoss += loss;
          if (loss > 0)
            this.thermal.convertDissipation(
              source.kind,
              source.targets,
              new DissipationBudget(loss),
            );
        }
      }
      for (const contact of stepContacts) {
        if (contact.separation > touchResolution) continue;
        const loss = -(contact.a.work + contact.b.work);
        if (loss > 0)
          this.thermal.convertDissipation(
            "contact",
            [contact.a, contact.b],
            new DissipationBudget(loss),
          );
      }
      this.thermal.step(elapsed);
      time += elapsed;
      remaining -= elapsed;
      const poseBeforeSettle = this.solids.poseVersion;
      this.driven((portions, drive) => {
        if (drive.kind === "follow")
          for (const body of portions) if (body instanceof Rigid) body.settle();
      });
      if (this.solids.poseVersion !== poseBeforeSettle)
        this.thermal.onPoseChanged();
    }
  }

  // [LAW:no-ambient-temporal-coupling] Split a tick at a change of physical
  // input. Neither a paint nor a change of ink moves that boundary.
  private beforeChange() {
    if (this.remainder <= 0) return;
    this.step(this.remainder);
    this.untilTick -= this.remainder;
    this.remainder = 0;
  }

  private change(now: number) {
    this.elapse(now);
    this.beforeChange();
  }

  discard() {
    for (const entry of this.entries.values())
      if (entry.status !== "unmeasured")
        for (const p of entry.portions) p.retire();
    this.entries.clear();
    this.links.clear();
    this.thermal.sync(this.claims, []);
    this.remainder = 0;
    this.untilTick = tick;
  }

  private reconnect(key: K, saved: Entry<S, SavedPortion>) {
    if (saved.status === "unmeasured") {
      this.entries.set(key, saved);
      return;
    }
    const entry = { ...saved, portions: [] };
    this.entries.set(key, entry);
    this.install(key, entry, saved.portions);
  }

  private install(key: K, material: Material<S>, saved?: SavedPortion[]) {
    const { cuts, density, elastic } = material.properties;
    const drive = this.claims.drives.get(key);
    const offset = this.claims.offsets.get(key);
    if (!saved && elastic && drive) elasticDrive(key, drive);
    const initial =
      saved ??
      cut(material.sheet, cuts).map((shape) => ({
        shape,
        density,
        offset,
        body: initialBody(drive),
        solid: this.claims.solids.get(key),
      }));
    for (const part of initial) {
      let portion: Portion;
      if ("soft" in part || (!("handle" in part) && elastic)) {
        portion = new Elastic(
          this.solver,
          this.origin,
          material.sheet,
          elastic!,
          part,
        );
      } else {
        portion = new Rigid(this.solver, this.origin, material.sheet, part);
      }
      material.portions.push(portion);
      portion.expose(this.solids, key, part.solid);
    }
    // [LAW:one-source-of-truth] Restored snapshots already carry Rapier's
    // retained forces and sleep states; apply initial drives only on admission.
    if (!saved && drive) {
      const displaced = Boolean(offset?.[0] || offset?.[1]);
      this.applyDrive(
        key,
        material.portions,
        drive,
        drive.kind !== "follow" || displaced,
      );
    }
  }

  // [LAW:one-source-of-truth] The key and its admitting fit identify the
  // same material through clipping, retirement, reclaim and solver rebuild.
  identity(key: K, now?: number): symbol | undefined {
    const entry = this.entries.get(key);
    // A coasting control remains reclaimable until its physical deadline.
    if (entry?.status === "retiring") {
      const instant = this.date.at(now ?? this.hostMs);
      if (entry.expires <= instant) return;
    }
    return entry?.status === "unmeasured" ? undefined : entry?.admission;
  }

  // [LAW:one-source-of-truth] The saved material sets the geometry. The
  // live host supplies the current ink and stacking order. This is neither
  // a physical input nor a display turn, so leave unsampled time intact.
  reconcile({ members }: MaterialFit<K, S>) {
    const next = new Map<K, Entry<S>>();
    for (const [key, entry] of this.entries)
      if (entry.status === "retiring") next.set(key, entry);
    if (next.size + members.size !== this.entries.size)
      throw new MotionError("Checkpoint requires the original layout");
    for (const [key, member] of members) {
      const entry = this.entries.get(key);
      if (
        member.status === "clipped" &&
        (entry?.status === "clipped" || entry?.status === "unmeasured")
      )
        next.set(key, entry);
      else if (
        member.status === "fitted" &&
        entry?.status === "fitted" &&
        refit(entry.sheet, member.sheet) === "ink"
      )
        next.set(key, { ...entry, sheet: member.sheet });
      else throw new MotionError(`Checkpoint layout differs at ${key}`);
    }
    this.entries = next;
  }

  // [LAW:no-ambient-temporal-coupling] Build the next set before changing
  // any forces. Split once at a physical change, never for the ink alone.
  fit(
    now: number,
    fit: MaterialFit<K, S> | Retired,
    admission = Symbol("admission"),
  ) {
    this.elapse(now);
    if (fit.kind !== "refit") {
      this.beforeChange();
      this.discard();
      if (fit.kind === "retired") {
        this.thermal.sync(this.claims, this.thermalPortions());
        return;
      }
    } else {
      this.withdraw(now, (key) => fit.members.get(key)?.status === "fitted");
    }
    const next = new Map<K, Entry<S>>();
    const changes: Array<() => void> = [];
    // [LAW:one-source-of-truth] Depth follows host order above coasting
    // material. Both the display and the step consume this one set.
    for (const [key, prior] of this.entries) {
      if (fit.members.has(key) || prior.status === "unmeasured") continue;
      if (prior.status === "retiring") {
        next.set(key, prior);
        continue;
      }
      const { portions } = prior;
      // [LAW:types-are-the-program] Layout membership ends here. Static
      // material leaves with its placement. Mobile material is released, as
      // if its drive ended first, and coasts in the world until reclaimed.
      if (!portions.some((p) => p.mobile)) {
        changes.push(() => portions.forEach((p) => p.retire()));
        continue;
      }
      next.set(key, {
        ...prior,
        status: "retiring",
        from: prior.status,
        expires: this.processed + reclaim,
      });
      // [LAW:one-source-of-truth] Withdrawing layout membership releases any
      // active non-free drive so coasting material moves freely without
      // spuriously waking already-free or un-driven assemblies.
      const hadActiveDrive = !sameDrive(
        effectiveDrive(this.claims.drives.get(key), true),
        unconstrained,
      );
      changes.push(() => {
        for (const p of portions) p.expose(this.solids, key);
        if (hadActiveDrive) this.applyDrive(key, portions, unconstrained);
      });
    }
    for (const [key, member] of fit.members) {
      const prior = this.entries.get(key);
      if (!prior || prior.status === "unmeasured") {
        if (member.status === "clipped")
          next.set(key, { status: "unmeasured" });
        else {
          const added: Attached<S> = {
            admission,
            status: "fitted",
            sheet: member.sheet,
            properties: this.claims.materials.get(key) ?? defaultMaterial,
            portions: [],
          };
          next.set(key, added);
          changes.push(() => this.install(key, added));
        }
        continue;
      }
      const sheet = member.status === "fitted" ? member.sheet : prior.sheet;
      const { portions } = prior;
      next.set(key, {
        admission: prior.admission,
        status: member.status,
        sheet,
        portions,
        properties: prior.properties,
      });
      const delta = refit(prior.sheet, sheet);
      const exposure =
        prior.status !== member.status && this.claims.solids.has(key);
      if (delta === "ink" && prior.status !== "retiring" && !exposure) continue;
      changes.push(() => {
        const shapes = delta === "shape" && cut(sheet, prior.properties.cuts);
        const drive = this.claims.drives.get(key);
        // [LAW:one-source-of-truth] Retiring already left material in the free
        // state; reinstall only when a non-free drive claims the reclaimed key.
        if (prior.status === "retiring" && drive && drive.kind !== "free")
          this.applyDrive(key, portions, drive);
        for (const [i, p] of portions.entries()) {
          if (p instanceof Elastic) {
            if (shapes) p.refit(shapes[i]!);
          } else if (shapes)
            this.exchange(key, p, sheet, {
              shape: shapes[i]!,
              prior: prior.sheet,
              drive,
            });
          else p.retarget(prior.sheet, sheet, drive, this.simulated);
          if (shapes || exposure)
            p.expose(
              this.solids,
              key,
              member.status === "fitted"
                ? this.claims.solids.get(key)
                : undefined,
            );
        }
      });
    }
    if (changes.length) this.beforeChange();
    // Own new portions before installation so a failed collider build
    // unwinds every portion already created through the usual discard.
    this.entries = next;
    // [LAW:no-ambient-temporal-coupling] Accepted exchanges belong to the
    // next sample, even if the selection changes before the next paint.
    const pending = this.exchanges.length;
    try {
      for (const change of changes) change();
      this.solids.wakeOverlaps();
      // [LAW:types-are-the-program] A valid refit can take the material from
      // under an installed point. That connection alone suspends, as an end
      // awaiting its fit does, and acts again once its support returns.
      this.connect();
      this.thermal.sync(this.claims, this.thermalPortions());
    } catch (error) {
      this.exchanges.length = pending;
      throw error;
    }
  }

  private exchange(key: K, p: Rigid, sheet: S, change: Redistribution) {
    const balance = p.redistribute(sheet, change, this.simulated);
    this.exchanges.push({
      key,
      interval: [...p.interval],
      time: this.simulated / unitsPerSecond,
      ...balance,
    });
    return balance;
  }

  transfer(now: number, key: K, flow: Transfer, admission: symbol) {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" && entry?.status !== "clipped")
      throw new MotionError(`No attached material named ${key}`);
    const { portions, sheet } = entry;
    if (!portions.every((p) => p instanceof Rigid))
      throw new MotionError("Mass transfer requires rigid material");
    const total = totalMass(portions);
    const removed = flow.remove?.mass ?? 0;
    if (removed !== "all" && removed >= total)
      throw new MotionError(
        `Removal must leave material on ${key} or replace it all`,
      );
    const remaining = removed === "all" ? 0 : total - removed;
    const mass = remaining + (flow.add?.mass ?? 0);
    this.change(now);
    // [LAW:one-source-of-truth] Proportional transfer leaves each portion's
    // mass share invariant, and fitMass preserves Rapier's retained userForce.
    const nextAdmission = removed === "all" ? admission : entry.admission;
    for (const p of portions) {
      const beforeMass = p.mass;
      const share = beforeMass / total;
      const afterMass = mass * share;
      const removedMass = removed === "all" ? beforeMass : removed * share;
      const addedMass = (flow.add?.mass ?? 0) * share;
      const balance = this.exchange(key, p, sheet, {
        flow,
        share,
        mass: afterMass,
      });
      this.thermal.applyMassTransfer(
        entry.admission,
        nextAdmission,
        key,
        p.interval,
        beforeMass,
        afterMass,
        removedMass,
        flow.remove?.to,
        addedMass,
        flow.add?.from,
        flow.add?.kelvin,
        balance.heat,
      );
    }
    if (removed === "all")
      this.entries.set(key, { ...entry, admission: nextAdmission });
  }

  heat(now: number, key: K, edit: HeatEdit) {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" && entry?.status !== "clipped")
      throw new MotionError(`No attached material named ${String(key)}`);
    if (!this.claims.thermals.has(key))
      throw new MotionError(`No thermal material named ${String(key)}`);
    this.change(now);
    this.thermal.heat(key, edit);
  }

  deposit(
    now: number,
    population: Population,
    samples: readonly DepositSample[],
    options: DepositConfig,
  ) {
    if (!this.claims.populations.has(population))
      throw new MotionError(
        "Deposit requires a population installed in this world",
      );
    this.change(now);
    this.thermal.deposit(population, samples, options);
  }

  // [LAW:one-source-of-truth] A broadcast carries one impulse per rule.
  // Sharing by mass keeps its effect independent of cuts and avoids
  // inventing a contact point in a gap between portions.
  push(now: number, keys: readonly K[], impulse: Impulse) {
    const skipped: K[] = [];
    let applied = false;
    for (const key of keys) {
      const entry = this.entries.get(key);
      if (
        !(entry?.status === "fitted" || entry?.status === "clipped") ||
        !entry.portions[0]!.dynamic
      ) {
        skipped.push(key);
        continue;
      }
      if (!applied) {
        this.change(now);
        applied = true;
      }
      const mass = totalMass(entry.portions);
      for (const p of entry.portions) p.push(impulse, mass);
    }
    return skipped;
  }

  // [LAW:parse-dont-validate] Admission establishes the point's domain.
  // Only the current fit can tell whether it lands on moving material.
  private hit(key: K, uv: ControlPoint) {
    const support = this.entries.get(key);
    if (support?.status !== "fitted")
      throw new MotionError(`No fitted control named ${key}`);
    // A later piece has greater depth when two faces share a cut edge.
    const body = support.portions.findLast((p) => p.covers(uv));
    if (!body) throw new MotionError("The impulse missed the fitted material");
    return body;
  }

  kick(now: number, key: K, uv: ControlPoint, impulse: Impulse) {
    const body = this.hit(key, uv);
    if (!body.dynamic)
      throw new MotionError("An impulse requires moving material");
    this.change(now);
    body.impulse(uv, impulse);
  }

  sample(now: number, mode: Advance = "display") {
    this.elapse(now, mode);
    const deformations: Array<Deformation<K>> = [];
    const pieces: Array<Piece<K>> = [];
    const materials: Array<MaterialSample<K, S>> = [];
    const members: Array<MemberState<K>> = [];
    for (const [key, entry] of this.entries) {
      const { status } = entry;
      if (status === "unmeasured") {
        members.push({ key, status: "clipped" });
        continue;
      }
      if (status !== "retiring") members.push({ key, status });
      const fragments = entry.portions.map((p) => p.sample(key, status));
      for (const fragment of fragments) {
        pieces.push(fragment.pose);
        if (fragment.surface) deformations.push(fragment.surface.deformation);
      }
      const coverage = entry.status === "retiring" ? entry.from : entry.status;
      if (coverage === "fitted")
        materials.push({ key, sheet: entry.sheet, fragments });
    }
    const { exchanges, driveWork, dampingLoss, elasticWork } = this;
    this.exchanges = [];
    this.elasticWork = this.driveWork = this.dampingLoss = 0;
    return {
      materials,
      observation: {
        members,
        pieces,
        contacts: this.solids.contacts.take(),
        // [LAW:nothing-unseen] [LAW:no-ambient-temporal-coupling] Sample
        // sustained geometric surface contacts at the advanced simulation date.
        touches: this.solids.touches(),
        exchanges,
        deformations,
        elasticWork,
        driveWork,
        dampingLoss,
        thermal: this.thermal.takeSummary(),
        simulatedSeconds: this.simulated / unitsPerSecond,
        omittedSeconds: this.omitted / unitsPerSecond,
      },
    };
  }

  dispose() {
    this.discard();
    this.exchanges = [];
    this.thermal.dispose();
    this.solids.contacts.dispose();
    this.solver.free();
  }
}
