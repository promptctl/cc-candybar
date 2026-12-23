import {
  ColliderDesc,
  JointData,
  RigidBodyDesc,
  RigidBodyType,
  World as Solver,
  type ImpulseJoint,
  type RigidBody,
  type Vector,
} from "@dimforge/rapier2d-compat";
import {
  MotionError,
  type Contact,
  type Exchange,
  type MemberState,
  type Piece,
  type Vec,
} from "./contract.js";
import {
  contains,
  coordinates,
  cut,
  materialCoordinates,
  pixelsPerMetre,
  refit,
  sheetPoint,
  type Bounds,
  type Cut,
  type MaterialCoordinates,
  type MaterialFit,
  type Retired,
} from "./geometry.js";
import { Grips, type Grip, type SavedGrip } from "./grip.js";
import { redistribute } from "./matter.js";
import {
  RuleConflict,
  sameMaterial,
  sameSettings,
  sameSurface,
  type Anchor,
  type Claims,
  type Connections,
  type Drive,
  type Owner,
  type Spring,
} from "./rules.js";
import { tetherAcceleration, type Tether } from "./tether.js";
import { Solids, type SavedSolid, type Solid } from "./solids.js";
import { PhysicalTime, units, unitsPerSecond } from "./time.js";
import {
  defaultMaterial,
  type ControlPoint,
  type Impulse,
  type MaterialProperties,
  type Speed,
  type Surface,
  type Transfer,
} from "./values.js";

// Contact prediction and Rapier must see the same gravity before and
// after the native world passes through a float32 snapshot.
const gravity = Math.fround(9.81);
const frequency = 19; // angular frequency in rad/s
const damping = 2 * 0.73 * frequency;
const tick = unitsPerSecond / 120;
const tickPrecision = 1e-12;
// [LAW:no-ambient-temporal-coupling] Admit at most twelve full ticks after a stalled
// display. Expose the gap separately from simulated time.
const displayLimit = 12 * tick;
type Advance = "display" | "explicit";

// [LAW:domain-language] The host may reclaim a coasting support for
// 180 ms, even when a stalled display admits less time to the solver.
const reclaim = units(180);

export interface Fragment<K> {
  readonly cut: Cut;
  readonly pivotPx: Vec;
  readonly pose: Piece<K>;
}
export interface MaterialSample<K, S extends Bounds> {
  readonly key: K;
  readonly sheet: S;
  readonly fragments: Array<Fragment<K>>;
}

function pointPx([u, v]: Vec, [w, h]: Vec): Vec {
  return [u * w, v * h];
}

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

interface SavedPortion {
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

class Portion {
  private readonly body: RigidBody;
  private shape: Cut;
  mass: number;
  readonly grips: Grips;
  private pivot: Vec = [0, 0];
  private goal = { x: 0, y: 0 };
  private size: Vec = [0, 0];
  radius = 0;
  private solid?: Solid;
  private pin?: Pin;
  readonly links = new Set<Tie>();
  constructor(
    private readonly solver: Solver,
    origin: RigidBody,
    bounds: Bounds,
    initial:
      | SavedPortion
      | {
          shape: Cut;
          drive: Drive | undefined;
          density: MaterialProperties["density"];
        },
  ) {
    this.shape = initial.shape;
    this.body =
      "handle" in initial
        ? solver.getRigidBody(initial.handle)
        : solver.createRigidBody(
            initial.drive ? RigidBodyDesc.dynamic() : RigidBodyDesc.fixed(),
          );
    this.grips = new Grips(
      solver,
      this.body,
      origin,
      () => this.wake(),
      "handle" in initial ? initial.grips : undefined,
    );
    if ("handle" in initial) {
      this.mass = initial.mass;
      this.pin = initial.pin;
      this.measure(bounds);
      this.target(bounds);
      return;
    }
    const { shape, drive } = initial;
    try {
      this.geometry(bounds, shape);
      this.mass = this.fitMass(bounds, initial);
      this.target(bounds);
      this.seat();
      if (drive) this.driveWith(drive);
      if (drive?.kind === "follow") this.body.sleep();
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

  private geometry(bounds: Bounds, shape: Cut) {
    const { body, solver } = this;
    this.solid?.remove();
    this.solid = undefined;
    while (body.numColliders()) solver.removeCollider(body.collider(0), false);
    // [LAW:one-source-of-truth] Rapier supplies compound area and inertia.
    // Its convex hull agrees with a box when two faces tile that box.
    // The triangle primitive gives different inertia for the same sheet.
    for (const face of shape.triangles) {
      const points = new Float32Array(
        face.flatMap((p) => coordinates(p, bounds.sizePx, shape.interval)),
      );
      const hull = ColliderDesc.convexHull(points);
      if (!hull) throw new MotionError("Cannot resolve a material face");
      // [LAW:comments-carry-meaning] The mass hulls have internal seams.
      // Only the fitted outer surface can make contact.
      solver.createCollider(hull.setCollisionGroups(0), body);
    }
    this.shape = shape;
  }

  // [LAW:one-source-of-truth] Density determines the amount on admission.
  // Subsequent fits derive density from that amount, so float32 roundoff in
  // Rapier cannot accumulate as a source of matter. The skin stays massless.
  private fitMass(
    bounds: Bounds,
    matter: { density: number } | { mass: number },
  ) {
    const { body } = this;
    const hulls = Array.from({ length: body.numColliders() }, (_, i) =>
      body.collider(i),
    ).filter((collider) => collider.density() !== 0);
    const area = hulls.reduce((sum, hull) => sum + hull.volume(), 0);
    const mass = "mass" in matter ? matter.mass : matter.density * area;
    const density = Math.fround(mass / area);
    if (!(density > 0 && Number.isFinite(density)))
      throw new MotionError("Cannot represent this mass on the fitted area");
    for (const hull of hulls) hull.setDensity(density);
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
    this.grips.clear();
    for (const link of this.links) link.detach();
    this.solid?.remove();
    this.solver.removeRigidBody(this.body);
  }

  expose<K>(
    solids: Solids<K>,
    key: K,
    bounds: Bounds,
    surface?: Surface | SavedSolid,
  ) {
    if (this.solid && surface && !("handle" in surface)) {
      this.solid.update(surface);
      return;
    }
    this.solid?.remove();
    this.solid =
      surface && solids.add(key, this.body, this.shape, bounds, this, surface);
  }

  get interval() {
    return this.shape.interval;
  }

  // [LAW:one-source-of-truth] A held point keeps the identity it had when
  // pressed: on a cut it is that piece's edge at every size, and elsewhere
  // the same point of the sheet. Its material alone decides if it remains.
  place(at: Vec, size: Vec): MaterialCoordinates {
    return materialCoordinates(at, size, this.shape.interval);
  }

  anchor(at: MaterialCoordinates, sizePx: Vec) {
    const point = sheetPoint(at, sizePx);
    if (!this.covers(point)) return undefined;
    return coordinates(point, sizePx, this.shape.interval);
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
      this.grips.refit((at) => this.anchor(at, bounds.sizePx));
      this.wake();
      this.solid?.wakeNeighbors();
    }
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
      this.solid?.wakeNeighbors();
      this.seat();
      // [LAW:one-source-of-truth] Moving a fixed anchor changes the load of
      // every connection on it, though the joint and its points are reused.
      this.wakeJoined();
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
      this.rest(to);
      return;
    }
    const travel = { departs: now, arrives, remaining, speed };
    this.pin = { goal: to, travel };
    this.body.setLinvel(prescribed(travel), false);
    this.wakeJoined();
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
  }

  // [LAW:domain-language] The damping belongs to the drive. A released
  // body keeps its linear and angular momentum, even while still bound.
  driveWith(drive: Drive | undefined) {
    const { body } = this;
    const enabled = drive?.kind === "follow";
    if (drive?.kind === "hold") {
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
    this.wakeJoined();
    this.load(drive);
  }

  // [LAW:locality-or-seam] Every joint on this body adds its bound here:
  // the pointer's grips and each connection to other material.
  jointAcceleration(seconds: number) {
    const links = Array.from(this.links, (link) => link.tether(this));
    return tetherAcceleration(
      this.body,
      this.radius,
      [...this.grips.tethers(), ...links],
      seconds,
    );
  }

  /** A joint bears this body, so it may rest wherever its loads balance. */
  private get held() {
    return this.grips.held || this.links.size > 0;
  }

  /** A point in this body's local frame, in world metres. */
  worldPoint([x, y]: Vec) {
    const { x: ox, y: oy } = this.body.translation(),
      angle = this.body.rotation();
    const c = Math.cos(angle),
      s = Math.sin(angle);
    return { x: ox + c * x - s * y, y: oy + s * x + c * y };
  }

  velocityAt(point: Vector) {
    return this.body.velocityAtPoint(point);
  }

  local(point: Vec, sizePx: Vec) {
    return coordinates(point, sizePx, this.shape.interval);
  }

  join(other: Portion, data: JointData) {
    return this.solver.createImpulseJoint(data, this.body, other.body, false);
  }

  // [LAW:single-enforcer] The one way Motion wakes a body. A changed load
  // on dynamic material reaches every dynamic body joined to it, however far
  // along the joints. Fixed or prescribed material takes no pull, so a load
  // on it moves nothing and the wake neither passes it nor wakes it: Rapier
  // wakes everything joined to an awake pin. Rapier also wakes a joined
  // island, but only within the step, after contact prediction has looked,
  // and prediction treats a body still asleep as still.
  wake() {
    const joined = new Set<Portion>(this.dynamic ? [this] : []);
    for (const portion of joined)
      for (const link of portion.links) {
        const other = link.other(portion);
        if (other.dynamic) joined.add(other);
      }
    for (const portion of joined) portion.body.wakeUp();
  }

  // This body's own motion changed: a pin departed, a fixed anchor moved or
  // a drive changed. That changes the load of every connection on it.
  private wakeJoined() {
    this.body.wakeUp();
    for (const link of this.links) link.other(this).wake();
  }

  push([x, y]: Impulse, totalMass: number) {
    const share = this.mass / totalMass;
    this.body.applyImpulse({ x: x * share, y: y * share }, false);
    this.wake();
  }

  covers(point: Vec) {
    return contains(this.shape.triangles, point);
  }

  impulse([px, py]: Vec, [jx, jy]: Impulse) {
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

  // [LAW:single-enforcer] The only writer of this body's applied force and
  // torque. Each step rebuilds them from every contributor, so none can
  // erase another's. A sleeping body keeps its last load for its wake.
  load(drive: Drive | undefined) {
    if (!this.moving) return;
    const body = this.body;
    body.resetForces(false);
    body.resetTorques(false);
    if (drive?.kind !== "follow") return;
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

/** A connection as one of its bodies sees it. */
interface Tie {
  tether(portion: Portion): Tether;
  /** The body at the connection's other end. */
  other(portion: Portion): Portion;
  /** A changed attachment changes the load on every body it joins. */
  wake(): void;
  detach(): void;
}

interface End<K> {
  readonly key: K;
  readonly admission: symbol;
  readonly portion: Portion;
  readonly local: Vec;
}
type Ends<K> = readonly [End<K>, End<K>];

// [LAW:types-are-the-program] Where one declared end of a connection lies.
// Unmeasured, coasting and expired material awaits. Measured material with
// nothing under the point misses it. Only an attached end can bear a joint.
type Reach<K> =
  | { readonly kind: "attached"; readonly end: End<K> }
  | { readonly kind: "awaiting" | "missing" };

interface Planned<K> {
  readonly owner: Owner;
  readonly pair: string;
  readonly spring: Spring<K>;
  readonly reach: readonly [Reach<K>, Reach<K>];
}

/** One end of an installed connection, and the piece it acts on. */
export interface Attachment<K> {
  readonly key: K;
  readonly at: ControlPoint;
  /** Absent while the end awaits material or its point misses it. */
  readonly on:
    | { readonly admission: symbol; readonly interval: Vec }
    | undefined;
}
export type Attachments<K> = ReadonlyMap<
  Owner,
  ReadonlyMap<string, readonly [Attachment<K>, Attachment<K>]>
>;

interface SavedLink<K> {
  readonly owner: Owner;
  readonly pair: string;
  readonly handle: number;
  readonly spring: Spring<K>;
  readonly ends: ReadonlyArray<{
    key: K;
    admission: symbol;
    portion: number;
    local: Vec;
  }>;
}

// [LAW:types-are-the-program] A connection's joint exists exactly while its
// rule is installed and its ends lie on two attached pieces. Rapier owns the
// joint; each body sums it into its own loads.
class Link<K> implements Tie {
  constructor(
    private readonly solver: Solver,
    readonly spring: Spring<K>,
    readonly ends: Ends<K>,
    private readonly joint: ImpulseJoint,
  ) {
    for (const { portion } of ends) portion.links.add(this);
  }

  // Rapier's deferred joint wake would leave the frame scheduler idle. Each
  // end wakes after the change, so a removal wakes both sides it parted.
  wake() {
    for (const { portion } of this.ends) portion.wake();
  }

  static join<K>(solver: Solver, spring: Spring<K>, ends: Ends<K>) {
    const [a, b] = ends;
    const { stiffness, damping, length } = spring;
    const at = ([x, y]: Vec) => ({ x, y });
    const data = JointData.spring(
      length,
      stiffness,
      damping,
      at(a.local),
      at(b.local),
    );
    const link = new Link(
      solver,
      spring,
      ends,
      a.portion.join(b.portion, data),
    );
    link.wake();
    return link;
  }

  /** Whether the joint is still in the solver, so it can still act. */
  get attached() {
    return this.ends[0].portion.links.has(this);
  }

  // [LAW:one-source-of-truth] A joint is reusable when it still joins the
  // same points of the same pieces and its settings are equal. Rapier cannot
  // retune a spring joint, so other settings need a new one.
  reusable(spring: Spring<K>, ends: Ends<K>) {
    return (
      this.attached &&
      sameSettings(this.spring, spring) &&
      ends.every(({ portion, local }, i) => {
        const mine = this.ends[i]!;
        return (
          mine.portion === portion &&
          mine.local[0] === local[0] &&
          mine.local[1] === local[1]
        );
      })
    );
  }

  other(portion: Portion) {
    const [a, b] = this.ends;
    return (a.portion === portion ? b : a).portion;
  }

  tether(portion: Portion): Tether {
    const [a, b] = this.ends;
    const [self, other] = a.portion === portion ? [a, b] : [b, a];
    const target = other.portion.worldPoint(other.local);
    const { stiffness, damping, length } = this.spring;
    return {
      local: self.local,
      target,
      velocity: other.portion.velocityAt(target),
      stiffness,
      damping,
      length,
    };
  }

  // Retiring either body ends the joint before Rapier would drop it.
  detach() {
    if (!this.ends[0].portion.links.delete(this)) return;
    this.ends[1].portion.links.delete(this);
    this.solver.removeImpulseJoint(this.joint, false);
    this.wake();
  }

  capture(owner: Owner, pair: string): SavedLink<K> {
    return {
      owner,
      pair,
      handle: this.joint.handle,
      spring: this.spring,
      ends: this.ends.map(({ key, admission, portion, local }) => ({
        key,
        admission,
        portion: portion.interval[0],
        local,
      })),
    };
  }
}

// [LAW:types-are-the-program] A key can precede its first measurement.
// Only measured material can coast. Only the coasting state has a deadline.
interface Material<S extends Bounds, P = Portion> {
  readonly admission: symbol;
  readonly properties: MaterialProperties;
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
  readonly open: (now?: number) => Dynamics<K, S>;
}

export class Dynamics<K, S extends Bounds = Bounds> {
  private readonly solver: Solver;
  private readonly solids: Solids<K>;
  private readonly origin: RigidBody;
  private entries = new Map<K, Entry<S>>();
  private exchanges: Array<Exchange<K>>;
  private date = new PhysicalTime();
  private hostMs = 0;
  private processed = 0;
  private remainder = 0;
  private untilTick = tick;
  private simulated = 0;
  private omitted = 0;

  private claims: Claims<K> = {
    drives: new Map(),
    solids: new Map(),
    grabs: new Set(),
    materials: new Map(),
    connections: new Map(),
  };
  private links = new Map<Owner, Map<string, Link<K>>>();
  private pauses = 0;

  constructor(saved?: {
    bytes: Uint8Array;
    origin: number;
    pending: ReadonlyArray<Contact<K>>;
    exchanges: ReadonlyArray<Exchange<K>>;
  }) {
    this.solver = saved
      ? Solver.restoreSnapshot(saved.bytes)
      : new Solver({ x: 0, y: gravity });
    this.solids = new Solids<K>(this.solver, saved?.pending);
    this.exchanges = saved?.exchanges.slice() ?? [];
    this.origin = saved
      ? this.solver.getRigidBody(saved.origin)
      : this.solver.createRigidBody(RigidBodyDesc.fixed());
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
    };
    const links = Array.from(this.links, ([owner, owned]) =>
      Array.from(owned, ([pair, link]) => link.capture(owner, pair)),
    ).flat();
    const { drives, grabs, materials, solids, connections } = this.claims;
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
      open(now?: number) {
        const next = new Dynamics<K, S>(saved);
        try {
          next.claims = { drives, grabs, materials, solids, connections };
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
          for (const link of links) next.relink(link);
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
    const instant = this.date.at(now);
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
      if (entry.status === "retiring") continue;
      const drive = next.drives.get(key),
        old = this.claims.drives.get(key);
      if (drive?.kind !== old?.kind) {
        driveChanged = true;
        changed.push(() => entry.portions.forEach((p) => p.driveWith(drive)));
      } else if (
        drive?.kind === "hold" &&
        old?.kind === "hold" &&
        drive.speed !== old.speed &&
        entry.portions.some((p) => p.moving)
      ) {
        // [LAW:one-source-of-truth] A still pin reads the speed from its
        // claim at the next refit. Only travel in progress needs retiming.
        changed.push(() =>
          entry.portions.forEach((p) => p.movePin(drive.speed, this.simulated)),
        );
      }
      const surface = next.solids.get(key),
        prior = this.claims.solids.get(key);
      if (entry.status === "fitted" && !sameSurface(surface, prior))
        changed.push(() =>
          entry.portions.forEach((p) =>
            p.expose(this.solids, key, entry.sheet, surface),
          ),
        );
    }
    // [LAW:no-ambient-temporal-coupling] Resolve every connection before
    // any physical effect. A refused change keeps its grips, time and joints.
    const plan = this.plan(next.connections);
    for (const { owner, pair, spring, reach } of plan)
      for (const [i, end] of reach.entries())
        if (
          end.kind === "missing" &&
          !this.claims.connections.get(owner)?.has(pair)
        ) {
          const { key } = spring.ends[i]!;
          throw new RuleConflict(
            String(key),
            `A connection point misses the material of ${key}`,
          );
        }
    const joints = this.joints(plan);
    const released = this.withdraw(now, (key) => next.grabs.has(key));
    // [LAW:no-ambient-temporal-coupling] A connection is a physical input:
    // the old joints act up to this instant, as a changed drive does.
    const physical = changed.length > 0 || this.relinks(joints);
    if (physical && !released) this.change(now);
    for (const apply of changed) apply();
    this.claims = next;
    this.connect(joints);
    return released || driveChanged || (physical && this.moving);
  }

  // [LAW:parse-dont-validate] A connection point on attached material must
  // land on it, as a strike must. Unmeasured or coasting material answers
  // no end, which suspends the connection until it returns.
  private endpoint({ key, at }: Anchor<K>): Reach<K> {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" && entry?.status !== "clipped")
      return { kind: "awaiting" };
    const { sizePx } = entry.sheet;
    const point = pointPx(at, sizePx);
    // A later piece has greater depth when two faces share a cut edge.
    const portion = entry.portions.findLast((p) => p.covers(point));
    if (!portion) return { kind: "missing" };
    const local = portion.local(point, sizePx);
    const { admission } = entry;
    return { kind: "attached", end: { key, admission, portion, local } };
  }

  private plan(connections: Connections<K>): Array<Planned<K>> {
    return Array.from(connections, ([owner, owned]) =>
      Array.from(owned, ([pair, spring]) => {
        const [a, b] = spring.ends;
        const reach = [this.endpoint(a), this.endpoint(b)] as const;
        return { owner, pair, spring, reach };
      }),
    ).flat();
  }

  // [LAW:dataflow-not-control-flow] The joints follow from the installed
  // connections and the attached material, whatever changed either. Both
  // ends on one rigid piece exert only internal force, so need no joint.
  private joints(plan: ReadonlyArray<Planned<K>>) {
    const joints: Array<Planned<K> & { ends: Ends<K> }> = [];
    for (const entry of plan) {
      const [a, b] = entry.reach;
      if (a.kind !== "attached" || b.kind !== "attached") continue;
      if (a.end.portion !== b.end.portion)
        joints.push({ ...entry, ends: [a.end, b.end] });
    }
    return joints;
  }

  private relinks(joints: ReturnType<typeof this.joints>) {
    let kept = 0;
    for (const { owner, pair, spring, ends } of joints) {
      if (!this.links.get(owner)?.get(pair)?.reusable(spring, ends))
        return true;
      kept++;
    }
    let live = 0;
    for (const owned of this.links.values())
      for (const link of owned.values()) if (link.attached) live++;
    return live !== kept;
  }

  private connect(joints = this.joints(this.plan(this.claims.connections))) {
    const next = new Map<Owner, Map<string, Link<K>>>();
    for (const { owner, pair, spring, ends } of joints) {
      const prior = this.links.get(owner)?.get(pair);
      const link = prior?.reusable(spring, ends)
        ? prior
        : Link.join(this.solver, spring, ends);
      next.set(owner, (next.get(owner) ?? new Map()).set(pair, link));
    }
    for (const [owner, owned] of this.links)
      for (const [pair, link] of owned)
        if (next.get(owner)?.get(pair) !== link) link.detach();
    this.links = next;
  }

  /** Where each installed connection's ends lie, from the same resolution
   * that binds its joint. */
  attachments(): Attachments<K> {
    const all = new Map<
      Owner,
      Map<string, readonly [Attachment<K>, Attachment<K>]>
    >();
    for (const { owner, pair, spring, reach } of this.plan(
      this.claims.connections,
    )) {
      const [a, b] = reach.map((end, i): Attachment<K> => {
        const { key, at } = spring.ends[i]!;
        const on =
          end.kind === "attached"
            ? {
                admission: end.end.admission,
                interval: [...end.end.portion.interval] as Vec,
              }
            : undefined;
        return { key, at, on };
      });
      all.set(owner, (all.get(owner) ?? new Map()).set(pair, [a!, b!]));
    }
    return all;
  }

  private relink({ owner, pair, handle, spring, ends }: SavedLink<K>) {
    const [a, b] = ends.map(({ key, admission, portion, local }) => {
      const entry = this.entries.get(key);
      const found =
        entry?.status === "fitted" || entry?.status === "clipped"
          ? entry.portions.find((p) => p.interval[0] === portion)
          : undefined;
      if (!found) throw new MotionError(`A saved connection lost ${key}`);
      return { key, admission, portion: found, local };
    });
    const joint = this.solver.getImpulseJoint(handle);
    const link = new Link(this.solver, spring, [a!, b!], joint);
    this.links.set(owner, (this.links.get(owner) ?? new Map()).set(pair, link));
  }

  private grabbable(key: K, portion: number) {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" || !this.claims.grabs.has(key)) return;
    // [LAW:one-source-of-truth] At a shared cut the frontmost hit owns
    // the press. Coordinates alone cannot identify the moving portion.
    const body = entry.portions.find((p) => p.interval[0] === portion);
    if (!body?.dynamic) return;
    return { body, size: entry.sheet.sizePx };
  }

  // [LAW:parse-dont-validate] A material point already lies on its portion.
  // Asking the portion's coverage again would be a second, rounder answer.
  pick(
    { key, portion, at }: { key: K; portion: number; at: Vec },
    id?: symbol,
  ): Grip | undefined {
    const target = this.grabbable(key, portion);
    if (!target) return;
    const { body, size } = target;
    const local = coordinates(at, size, body.interval);
    return body.grips.pick(
      body.place(at, size),
      local,
      (now) => this.change(now),
      id,
    );
  }

  grip(key: K, portion: number, id: symbol): Grip | undefined {
    return this.grabbable(key, portion)?.body.grips.get(id, (now) =>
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

  // [LAW:no-ambient-temporal-coupling] Each input advances the old forces to
  // the host's current tick before the solver changes its material or goal.
  elapse(nowMs: number, mode: Advance = "display") {
    const instant = this.date.at(nowMs);
    this.hostMs = nowMs;
    const elapsed = instant - this.processed;
    const limit = mode === "display" ? displayLimit : elapsed;
    const admitted = this.suspended ? 0 : Math.min(elapsed, limit);
    if (this.moving) this.omitted += elapsed - admitted;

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
    if (!this.moving) {
      this.remainder = 0;
      this.untilTick = tick;
    }
  }

  private advanceTo(instant: number) {
    this.remainder += instant - this.processed;
    this.processed = instant;
    while (this.remainder >= this.untilTick && this.moving) {
      this.step(this.untilTick);
      this.remainder -= this.untilTick;
      this.untilTick = tick;
    }
  }

  private retireThrough(instant: number) {
    let next = Infinity;
    for (const [key, entry] of this.entries) {
      if (entry.status !== "retiring") continue;
      if (entry.expires > instant) {
        next = Math.min(next, entry.expires);
        continue;
      }
      for (const p of entry.portions) p.retire();
      this.entries.delete(key);
    }
    return next;
  }

  // [LAW:single-enforcer] Only current claims on attached portions supply
  // a drive or seat a body. A released body remains in the same solver.
  private driven(visit: (p: Portion, drive: Drive) => void) {
    for (const [key, drive] of this.claims.drives) {
      const entry = this.entries.get(key);
      if (entry?.status === "fitted" || entry?.status === "clipped")
        for (const p of entry.portions) visit(p, drive);
    }
  }

  // [LAW:one-source-of-truth] A pin arrives at an instant of the integer
  // timeline, so split the interval there. Contacts subdivide only within
  // a segment, in seconds.
  private step(interval: number) {
    const end = this.simulated + interval;
    while (this.simulated < end) {
      let next = end;
      this.driven((body, drive) => {
        if (drive.kind === "hold") next = Math.min(next, body.arrival);
      });
      this.integrate(this.simulated, next - this.simulated);
      this.simulated = next;
      this.driven((body, drive) => {
        if (drive.kind === "hold") body.arrive(next);
      });
    }
  }

  private integrate(start: number, interval: number) {
    let remaining = interval / unitsPerSecond;
    let time = start / unitsPerSecond;
    while (remaining > tickPrecision) {
      this.driven((body, drive) => body.load(drive));
      const elapsed = this.solids.step(time, remaining);
      time += elapsed;
      remaining -= elapsed;
      this.driven((body, drive) => {
        if (drive.kind === "follow") body.settle();
      });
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
    const { cuts, density } = material.properties;
    const initial =
      saved ??
      cut(material.sheet, cuts).map((shape) => ({
        shape,
        density,
        drive: this.claims.drives.get(key),
        solid: this.claims.solids.get(key),
      }));
    for (const part of initial) {
      const portion = new Portion(
        this.solver,
        this.origin,
        material.sheet,
        part,
      );
      material.portions.push(portion);
      portion.expose(this.solids, key, material.sheet, part.solid);
    }
  }

  // [LAW:one-source-of-truth] The key and its admitting fit identify the
  // same material through clipping, retirement, reclaim and solver rebuild.
  identity(key: K, now?: number): symbol | undefined {
    const entry = this.entries.get(key);
    // A delivery may retire an unrelated body on its way to the first
    // moving recipient. Both sides of replay observe the same instant.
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
      if (fit.kind === "retired") return;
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
      const { sheet, portions } = prior;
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
      changes.push(() =>
        portions.forEach((p) => {
          p.expose(this.solids, key, sheet);
          p.driveWith(undefined);
        }),
      );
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
        for (const [i, p] of portions.entries()) {
          if (prior.status === "retiring") p.driveWith(drive);
          if (shapes)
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
              sheet,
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
      // [LAW:types-are-the-program] A valid refit can take the material from
      // under an installed point. That connection alone suspends, as an end
      // awaiting its fit does, and acts again once its support returns.
      this.connect();
    } catch (error) {
      this.exchanges.length = pending;
      throw error;
    }
  }

  private exchange(key: K, p: Portion, sheet: S, change: Redistribution) {
    const balance = p.redistribute(sheet, change, this.simulated);
    this.exchanges.push({
      key,
      interval: [...p.interval],
      time: this.simulated / unitsPerSecond,
      ...balance,
    });
  }

  transfer(now: number, key: K, flow: Transfer, admission: symbol) {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" && entry?.status !== "clipped")
      throw new MotionError(`No attached material named ${key}`);
    const { portions, sheet } = entry;
    const total = portions.reduce((sum, p) => sum + p.mass, 0);
    const removed = flow.remove?.mass ?? 0;
    if (removed !== "all" && removed >= total)
      throw new MotionError(
        `Removal must leave material on ${key} or replace it all`,
      );
    const remaining = removed === "all" ? 0 : total - removed;
    const mass = remaining + (flow.add?.mass ?? 0);
    this.change(now);
    for (const p of portions) {
      const share = p.mass / total;
      this.exchange(key, p, sheet, { flow, share, mass: mass * share });
    }
    if (removed === "all") this.entries.set(key, { ...entry, admission });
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
      const mass = entry.portions.reduce((sum, p) => sum + p.mass, 0);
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
    const point = pointPx(uv, support.sheet.sizePx);
    // A later piece has greater depth when two faces share a cut edge.
    const body = support.portions.findLast((p) => p.covers(point));
    if (!body) throw new MotionError("The impulse missed the fitted material");
    return { body, point };
  }

  intervalAt(key: K, at: ControlPoint | number) {
    if (typeof at !== "number") return this.hit(key, at).body.interval;
    const part = this.grabbable(key, at);
    if (!part) throw new MotionError("Missing grabbable piece");
    return part.body.interval;
  }

  kick(now: number, key: K, uv: ControlPoint, impulse: Impulse) {
    const { body, point } = this.hit(key, uv);
    if (!body.dynamic)
      throw new MotionError("An impulse requires moving material");
    this.change(now);
    body.impulse(point, impulse);
  }

  sample(now: number, mode: Advance = "display") {
    this.elapse(now, mode);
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
      for (const fragment of fragments) pieces.push(fragment.pose);
      const coverage = entry.status === "retiring" ? entry.from : entry.status;
      if (coverage === "fitted")
        materials.push({ key, sheet: entry.sheet, fragments });
    }
    const exchanges = this.exchanges;
    this.exchanges = [];
    return {
      materials,
      observation: {
        members,
        pieces,
        contacts: this.solids.contacts.take(),
        exchanges,
        simulatedSeconds: this.simulated / unitsPerSecond,
        omittedSeconds: this.omitted / unitsPerSecond,
      },
    };
  }

  dispose() {
    this.discard();
    this.exchanges = [];
    this.solids.contacts.dispose();
    this.solver.free();
  }
}
