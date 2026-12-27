import { AirGrid, sameAir, perimeter } from "./air.js";
import { ParticleWorld } from "./particles.js";
import { Departure } from "./departure.js";
import type { ContactLossTicket } from "./contacts.js";
import {
  attract,
  receivingFace,
  candidate,
  detach,
  type Arrival,
  type Candidate,
} from "./assembly.js";
import {
  ActiveEvents,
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
  type Fracture,
  type MemberState,
  type Milestone,
  type Piece,
  type Vec,
} from "./contract.js";
import {
  contains,
  coordinates,
  cut,
  cutInterval,
  indexAt,
  pixelsPerMetre,
  pointPx,
  refit,
  type Bounds,
  type Cut,
  type Fragment,
  type MaterialFit,
  type MaterialSample,
  type Member,
  type Retired,
} from "./geometry.js";
import { stiffness } from "./lattice.js";
import { Elastic, type SavedElastic } from "./elastic.js";
import {
  evaluateInitiation,
  compress,
  type VoronoiCell,
  executeSplit,
  remnantDeformation,
  refitChip,
  type SpawnedRigidHandle,
  type SplitCarrier,
  type SplitRemnant,
  type SplitResult,
  type StrikeStimulus,
} from "./fracture.js";
import { Grips, type Grip, type GripHost, type SavedGrip } from "./grip.js";
import {
  Joints,
  Clamps,
  wakeJoined,
  type EndpointReach,
  type ResolvedEndpoint,
} from "./joints.js";
import { driveStep, redistribute, transport } from "./matter.js";
import {
  RuleConflict,
  elasticDrive,
  sameLighting,
  sameMaterial,
  sameSurface,
  type Anchor,
  type Claims,
  type Drive,
  type Population,
} from "./rules.js";
import {
  Solids,
  detachedSurface,
  footprint,
  type ExposedSurface,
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
  admit,
  defaultAmbientKelvin,
  defaultDebrisBottom,
  defaultMaterial,
  backingSurface,
  pressedSheet,
  brittle,
  impulse,
  type Press,
  type Stock,
  type Trigger,
  heatSchema,
  type ContactSurface,
  type ControlPoint,
  type DepositConfig,
  type DepositSample,
  type Elasticity,
  type FractureSettings,
  type HeatOptions,
  type Impulse,
  type MaterialProperties,
  type MaterialSupply,
  type Speed,
  type ThermalSettings,
  type Transfer,
} from "./values.js";

// Match gravity before and after a float32 snapshot.
const gravity = Math.fround(9.81);
const frequency = 19; // angular frequency in rad/s
const damping = 2 * 0.73 * frequency;
const tick = unitsPerSecond / 120;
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

interface SavedRigid {
  readonly partId: number;
  readonly pieceId: number;
  readonly handle: number;
  readonly shape: Cut;
  readonly remnantInk: Cut | undefined;
  readonly original: Cut;
  readonly measured: Bounds;
  readonly mass: number;
  readonly pin: Pin | undefined;
  readonly solid: SavedSolid | undefined;
}

type Redistribution =
  | { shape: Cut; prior: Bounds; drive: Drive | undefined }
  | { flow: Transfer; share: number; mass: number };

type Portion = Rigid | Elastic;
class Rigid implements SpawnedRigidHandle, GripHost {
  readonly partId: number;
  readonly pieceId: number;
  readonly body: RigidBody;
  readonly clamps = new Clamps();
  private collider!: Collider;
  private shape: Cut;
  private remnantInk?: Cut;
  mass: number;
  area!: number;
  inertia!: number;
  private pivotPxValue: Vec = [0, 0];
  private goal = { x: 0, y: 0 };
  private size: Vec = [0, 0];
  readonly original: Cut;
  measured!: Bounds;
  radius = 0;
  private solid?: Solid;
  private patches?: ReturnType<typeof perimeter> | undefined;
  displace(field: AirGrid) {
    if (this.solid)
      field.impose(
        this.body,
        (this.patches ??= perimeter(this.shape, this.measured.sizePx)),
      );
  }
  private pin?: Pin;
  constructor(
    private readonly solver: Solver,
    bounds: Bounds,
    initial:
      | SavedRigid
      | {
          partId: number;
          pieceId: number;
          shape: Cut;
          offset: Vec | undefined;
          body: RigidBodyDesc;
          density: MaterialProperties["density"];
        }
      | {
          partId: number;
          pieceId: number;
          shape: Cut;
          mass: number;
          body: RigidBodyDesc;
        },
  ) {
    this.partId = initial.partId;
    this.pieceId = initial.pieceId;
    this.shape = initial.shape;
    this.original = "original" in initial ? initial.original : initial.shape;
    this.body =
      "handle" in initial
        ? solver.getRigidBody(initial.handle)
        : solver.createRigidBody(initial.body);
    if ("handle" in initial) {
      this.mass = initial.mass;
      this.remnantInk = initial.remnantInk;
      this.pin = initial.pin;
      this.collider = this.body.collider(0);
      this.measure(initial.measured);
      this.target(bounds);
      return;
    }
    try {
      this.geometry(bounds, initial.shape, initial);
      this.measure(bounds);
      this.mass =
        "mass" in initial ? initial.mass : initial.density * this.area;
      this.target(bounds);
      // Split children take their pose together after mass reconciliation.
      if ("offset" in initial) {
        this.seat();
        const [dx, dy] = initial.offset ?? [0, 0];
        if (dx || dy)
          this.moveCentre({ x: this.goal.x + dx, y: this.goal.y + dy });
      }
    } catch (error) {
      this.retire();
      throw error;
    }
  }

  capture(): SavedRigid {
    return {
      partId: this.partId,
      pieceId: this.pieceId,
      handle: this.body.handle,
      shape: this.shape,
      remnantInk: this.remnantInk,
      original: this.original,
      measured: this.measured,
      mass: this.mass,
      pin: this.pin,
      solid: this.solid?.capture(),
    };
  }

  // [LAW:one-source-of-truth] One Rapier collider owns both mass
  // properties and contact geometry for each rigid piece.
  private geometry(
    bounds: Bounds,
    shape: Cut,
    matter: { density: number } | { mass: number },
  ) {
    const { body, solver } = this;
    const desc = footprint(shape, bounds);
    // Rapier computes the body's mass properties when the collider joins
    // it. Supply the material then, avoiding a second fit for every shard.
    if ("mass" in matter) desc.setMass(matter.mass);
    else desc.setDensity(matter.density);
    this.solid?.remove();
    this.solid = undefined;
    if (this.collider) solver.removeCollider(this.collider, false);
    this.shape = shape;
    this.collider = solver.createCollider(
      desc
        .setCollisionGroups(0)
        .setActiveEvents(ActiveEvents.CONTACT_FORCE_EVENTS),
      body,
    );
  }

  private measure(bounds: Bounds) {
    this.patches = undefined;
    const { body, shape } = this;
    // [LAW:one-source-of-truth] The collider's local properties change only
    // on admission, replacement or a mass edit, never with the world pose.
    this.area = this.collider.volume();
    this.inertia = body.principalInertia();
    const localCentre = body.localCom();
    for (const value of [body.mass(), this.inertia])
      if (!(value > 0 && Number.isFinite(value)))
        throw new MotionError("Cannot represent the fitted mass and inertia");
    const [w, h] = bounds.sizePx,
      [a, b] = shape.interval;
    // The physical sheet can outlive a reflow. Keep its geometry without
    // retaining the host's retired ink or action closures.
    const { sizePx, extent, originPx, triangles } = bounds;
    this.measured = { sizePx, extent, originPx, triangles };
    let minY = Infinity,
      maxY = -Infinity;
    this.pivotPxValue = [
      ((a + b) * w) / 2 + localCentre.x * pixelsPerMetre,
      h / 2 + localCentre.y * pixelsPerMetre,
    ];
    this.radius = 0;
    for (const face of shape.triangles)
      for (const [x, y] of face) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        this.radius = Math.max(
          this.radius,
          Math.hypot(x - this.pivotPxValue[0], y - this.pivotPxValue[1]) /
            pixelsPerMetre,
        );
      }
    const spanY = Number.isFinite(minY) && maxY > minY ? maxY - minY : h;
    this.size = [((b - a) * w) / pixelsPerMetre, spanY / pixelsPerMetre];
  }

  private target({ originPx: [x, y] }: Bounds) {
    this.goal = {
      x: (x + this.pivotPxValue[0]) / pixelsPerMetre,
      y: (y + this.pivotPxValue[1]) / pixelsPerMetre,
    };
  }

  private moveCentre({ x, y }: { x: number; y: number }) {
    // Rapier updates the world centre on rotation and mass changes. Translate
    // the origin by the same displacement, including for asymmetric pieces.
    const origin = this.body.translation();
    const centre = this.body.worldCom();
    this.body.setTranslation(
      { x: origin.x + (x - centre.x), y: origin.y + (y - centre.y) },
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
    wakeJoined(this.solver, this, this.solid);
    this.solid?.remove();
    this.clamps.clear(this.solver);
    this.solver.removeRigidBody(this.body);
  }

  below(bottom: number, scratch: Vector) {
    const y = this.body.worldCom(scratch).y;
    if (y <= bottom) return false;
    // Most chips clear in a tick. Only resolve the orientation of a body
    // whose bounding circle still straddles the outlet.
    if (y - this.radius > bottom) return true;
    return this.collider.computeAabb().mins.y > bottom;
  }

  outgoing() {
    return transport(this, this);
  }

  expose<K>(solids: Solids<K>, key: K, surface?: ExposedSurface | SavedSolid) {
    this.solid = solids.expose(
      this.solid,
      this.partId,
      key,
      {
        kind: "rigid",
        body: this.body,
        collider: this.collider,
      },
      this.shape.interval,
      this,
      surface,
    );
  }

  get pivotPx(): Vec {
    return this.pivotPxValue;
  }

  get cut() {
    return this.shape;
  }

  get centre(): Vec {
    const pos = this.body.worldCom();
    return [pos.x, pos.y];
  }

  get angle(): number {
    return this.body.rotation();
  }

  get velocity(): Vec {
    const v = this.body.linvel();
    return [v.x, v.y];
  }

  get kineticEnergy() {
    return this.body.kineticEnergy();
  }

  worldPoint(point: Vec): Vec {
    const [x, y] = coordinates(
      point,
      this.measured.sizePx,
      this.shape.interval,
    );
    const world = this.body.worldPoint({ x, y });
    return [world.x, world.y];
  }

  velocityAtPoint([x, y]: Vec): Vec {
    const v = this.body.velocityAtPoint({ x, y });
    return [v.x, v.y];
  }

  get spin(): number {
    return this.body.angvel();
  }

  setCentreAndAngle(centre: Vec, angle: number): Vec {
    this.body.setRotation(angle, false);
    this.moveCentre({ x: centre[0], y: centre[1] });
    this.solid?.repositioned();
    return this.centre;
  }

  setKinematics([vx, vy]: Vec, angular: number) {
    // [LAW:one-source-of-truth] Rapier accepts these dynamic shards' velocities
    // as float32. Budget the exact values sent, including any recoil correction.
    const x = Math.fround(vx),
      y = Math.fround(vy),
      spin = Math.fround(angular);
    this.body.setLinvel({ x, y }, true);
    this.body.setAngvel(spin, true);
    this.solid?.invalidate();
    return { velocity: [x, y] as const, spin };
  }

  get interval() {
    return this.shape.interval;
  }

  frame(uv: Vec) {
    return {
      body: this.body,
      local: coordinates(
        pointPx(uv, this.measured.sizePx),
        this.measured.sizePx,
        this.shape.interval,
      ),
    };
  }

  endpoint(uv: Vec): ResolvedEndpoint {
    return {
      kind: "rigid",
      partId: this.partId,
      clamps: this.clamps,
      ...this.frame(uv),
    };
  }

  private motion() {
    const { body } = this;
    const { x, y } = body.linvel();
    return {
      mass: this.mass,
      inertia: this.inertia,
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
    if ("shape" in change) this.geometry(bounds, change.shape, this);
    else {
      this.collider.setMass(change.mass);
      this.mass = change.mass;
    }
    // Rapier defers mass updates on removal and edits until its next step.
    // A live refit needs the new centre and inertia for this same transfer.
    body.recomputeMassPropertiesFromColliders();
    this.measure(bounds);
    if ("shape" in change) {
      if (this.dynamic) this.moveCentre(centre);
      this.retarget(change.prior, bounds, change.drive, now);
    } else {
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
        wakeJoined(this.solver, this);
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
        wakeJoined(this.solver, this, this.solid);
      }
      return;
    }
    const travel = { departs: now, arrives, remaining, speed };
    this.pin = { goal: to, travel };
    this.body.setLinvel(prescribed(travel), false);
    this.body.wakeUp();
    wakeJoined(this.solver, this, this.solid);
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
    if (wake) wakeJoined(this.solver, this, this.solid);
  }

  /** A joint bears this body, so it may rest wherever its loads balance. */
  get held() {
    return (
      this.clamps.held ||
      this.solver.impulseJoints.hasJointsAttachedToRigidBody(this.body.handle)
    );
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

  // [LAW:one-source-of-truth] Keep surviving attached remnants' action face
  // indices synchronized with the live host sheet across ink/shape refits, or
  // return false when the new layout sheet no longer covers the remnant's UVs.
  rebindSheetFaces(nextSheet: Bounds): boolean {
    const [w, h] = nextSheet.extent ?? nextSheet.sizePx;
    const sheetUv = nextSheet.triangles.map(
      ([a, b, c]) =>
        [
          [a[0] / w, a[1] / h],
          [b[0] / w, b[1] / h],
          [c[0] / w, c[1] / h],
        ] as const,
    );
    const nextFaces: number[] = [];
    for (const [a, b, c] of this.shape.uv) {
      const idx = indexAt(sheetUv, [
        (a[0] + b[0] + c[0]) / 3,
        (a[1] + b[1] + c[1]) / 3,
      ]);
      if (idx < 0) return false;
      nextFaces.push(idx);
    }
    this.remnantInk = { ...this.shape, faces: nextFaces };
    return true;
  }

  // A remnant can wear another drawing while its collider still belongs
  // to the admitted sheet. An arrival always draws its own fitted cut.
  useFittedCut() {
    this.remnantInk = undefined;
  }

  impulse(uv: Vec, [jx, jy]: Impulse) {
    const {
      body,
      local: [x, y],
    } = this.frame(uv);
    body.applyImpulseAtPoint(
      { x: jx, y: jy },
      body.worldPoint({ x, y }),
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
  // integrates and measure work over the accepted displacement.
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
    body.addTorque(-this.inertia * frequency ** 2 * body.rotation(), false);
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
      cut: this.remnantInk ?? this.shape,
      pivotPx: this.pivotPxValue,
      radius: this.radius,
      partId: this.partId,
      pieceId: this.pieceId,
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

type Remnant<R = Rigid> = SplitRemnant<R>;
type PropagatingRemnant<R = Rigid> = Extract<
  Remnant<R>,
  { readonly state: "propagating" }
>;

// [LAW:types-are-the-program] Make mixed Rigid/Elastic arrays, Elastic-plus-
// rupture combinations, and out-of-sync side-table wave maps unrepresentable.
interface RigidMatter<R = Rigid> {
  readonly kind: "rigid";
  readonly pieces: readonly R[];
}

interface ElasticMatter<E = Elastic> {
  readonly kind: "elastic";
  readonly strip: E;
}

interface Assembly<R = Rigid> {
  readonly kind: "assembly";
  arrivals: Array<Arrival<R>>;
  pending?: ReadonlyArray<{ readonly shape: Cut; readonly backing: number }>;
}

interface FracturedMatter<R = Rigid> {
  /** Original rightmost material coordinate, independent of ink refits. */
  readonly tip: number;
  readonly kind: "fractured";
  arrivals: Array<Arrival<R>>;
  readonly admittedSheet: Bounds;
  readonly epicentrePx: Vec;
  readonly startTime: number;
  readonly frontSpeed: number;
  readonly coreRadius: number;
  remnants: Array<Remnant<R>>;
}

type IntactMatter<R = Rigid, E = Elastic> = RigidMatter<R> | ElasticMatter<E>;

function rightEdge(cells: readonly VoronoiCell[]) {
  return cells.reduce((end, cell) => Math.max(end, cell.cut.interval[1]), 0);
}

function attached(rem: Remnant) {
  return rem.state === "propagating" || rem.rigid.held;
}

// [LAW:one-source-of-truth] Merged cuts carry the extent of their cells.
// Arrest can release the tip in a group without ever splitting that cell.
function passedTip({ matter }: Pressed<Bounds>) {
  return (
    matter.kind === "fractured" &&
    !matter.remnants.some(
      (r) => r.rigid.original.interval[1] === matter.tip && attached(r),
    )
  );
}
type OpenMatter<R = Rigid> = Assembly<R> | FracturedMatter<R>;
type Matter<R = Rigid, E = Elastic> = IntactMatter<R, E> | OpenMatter<R>;

function openMatter<R, E>(matter: Matter<R, E>): matter is OpenMatter<R> {
  return matter.kind === "assembly" || matter.kind === "fractured";
}

function seated(matter: OpenMatter) {
  return (
    !(matter.kind === "assembly" && matter.pending?.length) &&
    matter.arrivals.every((a) => a.attachment.kind === "seated")
  );
}

// [LAW:single-enforcer] The adhesive face remains a solid even if an
// author withdraws a contact override while a stock cut is locked.
function contactSurface<K>(claims: Claims<K>, key: K, matter: Matter) {
  return (
    claims.solids.get(key) ??
    (matter.kind === "assembly" ? backingSurface : undefined)
  );
}

function claimDelivery<K>(claims: Claims<K>, key: K) {
  if (claims.gatherings.has(key) || claims.offsets.has(key))
    throw new RuleConflict(
      String(key),
      `Layout delivery owns the supply and offset on ${String(key)}`,
    );
}

// [LAW:types-are-the-program] A key can precede its first measurement.
// Only intact measured material can coast in the 180 ms retiring window;
// fractured controls release their remnants into loose debris on removal.
interface ControlMaterial<S extends Bounds, M = Matter, G = Grips> {
  readonly admission: symbol;
  properties: MaterialProperties;
  sheet: S;
  readonly grips: G;
  matter: M;
  retiring?: Frozen;
}

interface Frozen {
  readonly drive: Drive | undefined;
  readonly id: symbol;
  readonly surface: ContactSurface;
  readonly heat: ThermalSettings;
  readonly speed: number;
}

type Pressed<S extends Bounds> = AttachedEntry<S> & {
  readonly retiring: Frozen;
  readonly properties: MaterialProperties & {
    elastic: Elasticity;
    fracture: FractureSettings;
  };
};

interface Destination {
  readonly supply: Stock | "instant";
  readonly wait?: {
    readonly id: symbol;
    readonly gate: Trigger;
    readonly opened: boolean;
  };
}

const cooling: ThermalSettings = {
  specificHeat: 10,
  convection: 180,
  kelvin: undefined,
  emissivity: 0,
};

// A restore may owe steps preceding the checkpoint. A fracture or queued
// retirement during those steps must imprint the earlier reading.
interface EarlierReading<S> {
  readonly until: number;
  readonly sheet: S;
  readonly previous?: EarlierReading<S>;
}

type AttachedEntry<S extends Bounds, M = Matter, G = Grips> = ControlMaterial<
  S,
  M,
  G
> & {
  readonly status: "fitted" | "clipped";
  earlier?: EarlierReading<S>;
};

type RetiringEntry<
  S extends Bounds,
  R = Rigid,
  E = Elastic,
  G = Grips,
> = ControlMaterial<S, IntactMatter<R, E>, G> & {
  readonly status: "retiring";
  readonly expires: number;
  readonly from: "fitted" | "clipped";
};

type LiveEntry<S extends Bounds> = AttachedEntry<S> | RetiringEntry<S>;

type Entry<S extends Bounds> = { readonly status: "unmeasured" } | LiveEntry<S>;

type SavedEntry<S extends Bounds> =
  | { readonly status: "unmeasured" }
  | AttachedEntry<
      S,
      Matter<SavedRigid, SavedElastic>,
      readonly SavedGrip[] | undefined
    >
  | RetiringEntry<
      S,
      SavedRigid,
      SavedElastic,
      readonly SavedGrip[] | undefined
    >;

// [LAW:types-are-the-program] [LAW:composability] Each severed piece becomes an
// immutable DetachedShard value with its own frozen retiring ink, contact
// surface, and thermal settings, eliminating mutable batch merging in physics
// while sample() derives one Three.js draw layer per unique (key, sheet).
interface ShardExposure<S extends Bounds> {
  readonly state: "clipped" | "visible";
  readonly sheet: S;
}

interface DetachedShard<K, S extends Bounds, R = Rigid> {
  readonly departure?: symbol | undefined;
  readonly key: K;
  readonly admission: symbol;
  readonly exposure: ShardExposure<S>;
  readonly thermalSettings: ThermalSettings | undefined;
  readonly piece: R;
}

function hasSupports<K, S extends Bounds>(run: Departure<K, Pressed<S>>) {
  for (const [, part] of run.supports())
    if (hasMaterial(part.matter)) return true;
  return false;
}

function hasMaterial(matter: Matter) {
  return (
    !openMatter(matter) ||
    matter.arrivals.length > 0 ||
    (matter.kind === "fractured" && matter.remnants.length > 0)
  );
}

// [LAW:one-source-of-truth] Drawing and thermal samples see exactly the
// same material in the same order, including a partially seated sheet.
function visitMaterial<S extends Bounds>(
  { matter, status }: LiveEntry<S>,
  visit: (piece: Portion, status: Piece<unknown>["status"]) => void,
) {
  for (const piece of originalPortions(matter)) visit(piece, status);
  if (openMatter(matter))
    for (const { piece, attachment } of matter.arrivals)
      visit(piece, attachment.kind === "seated" ? status : "detached");
}

function originalPortions(matter: Matter): readonly Portion[] {
  switch (matter.kind) {
    case "rigid":
      return matter.pieces;
    case "elastic":
      return [matter.strip];
    case "assembly":
    case "fractured":
      return rigidPortions(matter);
  }
}

// [LAW:single-enforcer] Only seated arrivals participate in point loads,
// public connections, grips and heat applied to attached material.
function attachedPortions(matter: Matter): readonly Portion[] {
  if (!openMatter(matter) || !matter.arrivals.length)
    return originalPortions(matter);
  return [
    ...rigidPortions(matter),
    ...matter.arrivals
      .filter((a) => a.attachment.kind === "seated")
      .map((a) => a.piece),
  ];
}

function matterPortions(matter: Matter): readonly Portion[] {
  if (!openMatter(matter) || !matter.arrivals.length)
    return originalPortions(matter);
  return [...rigidPortions(matter), ...matter.arrivals.map((a) => a.piece)];
}

function rigidPortions(matter: RigidMatter | OpenMatter): readonly Rigid[] {
  if (matter.kind === "assembly") return [];
  return matter.kind === "rigid"
    ? matter.pieces
    : matter.remnants.map((r) => r.rigid);
}

function retireMatter(solver: Solver, matter: Matter) {
  if (matter.kind === "assembly") dropFaces(solver, matter);
  if (openMatter(matter))
    for (const arrival of matter.arrivals) detach(solver, arrival.attachment);
  for (const p of matterPortions(matter)) p.retire();
}

function dropFaces(solver: Solver, matter: Assembly) {
  if (!matter.pending) return;
  for (const { backing } of matter.pending)
    solver.removeCollider(solver.getCollider(backing), false);
  delete matter.pending;
}

function hasPropagatingRemnants(matter: Matter): boolean {
  return (
    matter.kind === "fractured" &&
    matter.remnants.some((r) => r.state === "propagating")
  );
}

function captureIntactMatter(
  matter: IntactMatter,
): IntactMatter<SavedRigid, SavedElastic> {
  return matter.kind === "rigid"
    ? { kind: "rigid", pieces: matter.pieces.map((p) => p.capture()) }
    : { kind: "elastic", strip: matter.strip.capture() };
}

function captureMatter(matter: Matter): Matter<SavedRigid, SavedElastic> {
  if (!openMatter(matter)) return captureIntactMatter(matter);
  const arrivals = matter.arrivals.map(({ piece, attachment }) => ({
    piece: piece.capture(),
    attachment,
  }));
  if (matter.kind === "assembly") return { ...matter, arrivals };
  return {
    ...matter,
    arrivals,
    remnants: matter.remnants.map((r) =>
      r.state === "propagating"
        ? { ...r, rigid: r.rigid.capture() }
        : { state: "anchored", rigid: r.rigid.capture() },
    ),
  };
}

function captureEntry<S extends Bounds>(entry: Entry<S>): SavedEntry<S> {
  if (entry.status === "unmeasured") return entry;
  const grips = entry.grips.capture();
  if (entry.status === "retiring")
    return { ...entry, grips, matter: captureIntactMatter(entry.matter) };
  return { ...entry, grips, matter: captureMatter(entry.matter) };
}

export interface PickTarget<K> {
  readonly key: K;
  readonly partId: number;
  readonly uv: Vec;
}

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
  for (const [pop, claimed] of a.populations) {
    const other = b.populations.get(pop);
    if (!other || !sameThermalSettings(claimed.thermal, other.thermal))
      return false;
  }
  return true;
}

// [LAW:one-way-deps] An instantaneous sheet needs no lifecycle. The adapter
// for changing ink supplies immutable values at the same material boundaries.
interface SheetTimeline<S> {
  fit(sheet: S, previous: S | undefined, instant: number): S;
  freeze(sheet: S, instant: number): S;
}

export class Dynamics<K, S extends Bounds = Bounds> {
  private readonly solver: Solver;
  private readonly solids: Solids<K>;
  private readonly joints: Joints<K>;
  private readonly thermal: Thermal<K>;
  private air: AirGrid | undefined;
  private readonly origin: RigidBody;
  private nextPartId: number;
  private entries = new Map<K, Entry<S>>();
  private selection: "initial" | "empty" | "live" | "departed" = "initial";
  private departures: Array<Departure<K, Pressed<S>>> = [];
  private destination: Destination | undefined;
  private queued: Press | undefined;
  private milestones: Milestone[] = [];
  private detachedShards: Array<DetachedShard<K, S>> = [];
  private readonly shardLayers = new WeakMap<Bounds, Map<K, symbol>>();
  private exchanges: Array<Exchange<K>>;
  private fractures: Array<Fracture<K>>;
  private elasticWork: number;
  private driveWork: number;
  private captureWork: number;
  private dampingLoss: number;
  private date = new PhysicalTime();
  private hostMs = 0;
  private processed = 0;
  private remainder = 0;
  private untilTick = tick;
  private simulated = 0;
  // Admitted time advances through sleep, too. Presentation can progress
  // without asking Rapier or thermal to take another step.
  private accepted = 0;
  get acceptedTime() {
    return this.accepted + this.remainder;
  }
  private omitted = 0;

  private claims: Claims<K> = {
    lamps: new Map(),
    instant: new Set(),
    elevations: new Map(),
    gatherings: new Map(),
    offsets: new Map(),
    drives: new Map(),
    solids: new Map(),
    observeTouches: false,
    grabs: new Set(),
    materials: new Map(),
    connections: new Map(),
    ambient: defaultAmbientKelvin,
    debrisBottom: defaultDebrisBottom,
    thermals: new Map(),
    populations: new Map(),
  };
  private pauses = 0;

  constructor(
    saved?: {
      bytes: Uint8Array;
      origin: number;
      nextPartId: number;
      pending: ReadonlyArray<Contact<K>>;
      exchanges: ReadonlyArray<Exchange<K>>;
      fractures: ReadonlyArray<Fracture<K>>;
      elasticWork: number;
      driveWork: number;
      captureWork: number;
      dampingLoss: number;
      thermal: SavedThermalState<K>;
    },
    private readonly timeline?: SheetTimeline<S>,
  ) {
    this.solver = saved
      ? Solver.restoreSnapshot(saved.bytes)
      : new Solver({ x: 0, y: gravity });
    this.nextPartId = saved?.nextPartId ?? 1;
    this.solids = new Solids<K>(this.solver, saved?.pending);
    this.joints = new Joints<K>(this.solver);
    this.thermal = new Thermal<K>(
      new ParticleWorld(this.solver, this.solids, () => this.nextPartId++),
      saved?.thermal,
    );
    this.exchanges = saved?.exchanges.slice() ?? [];
    this.fractures = saved?.fractures.slice() ?? [];
    this.elasticWork = saved?.elasticWork ?? 0;
    this.driveWork = saved?.driveWork ?? 0;
    this.captureWork = saved?.captureWork ?? 0;
    this.dampingLoss = saved?.dampingLoss ?? 0;
    this.origin = saved
      ? this.solver.getRigidBody(saved.origin)
      : this.solver.createRigidBody(RigidBodyDesc.fixed());
  }

  private makeGrips(saved?: {
    readonly grips: readonly SavedGrip[] | undefined;
    readonly resolveHost: (partId: number) => GripHost | undefined;
  }): Grips {
    return new Grips(
      this.solver,
      this.origin,
      () => {
        if (this.releaseUnanchoredRemnants()) {
          this.syncTopology();
          this.collectDebris();
        }
      },
      saved,
    );
  }

  // [LAW:single-enforcer] Settle live joints/clamps, unheld remnant detachment,
  // newly overlapped solid sleepers, and thermal portions in one canonical order.
  private syncTopology(replaced: readonly Portion[] = []): boolean {
    // Rapier removes a body's joints when it retires. Bind surviving ends
    // to their new bodies while both generations still exist.
    this.joints.sync(this.claims.connections, (a) => this.endpoint(a));
    for (const parent of replaced) parent.retire();
    this.releaseUnanchoredRemnants();
    if (this.claims.gatherings.size) this.recover();
    this.solids.wakeOverlaps();
    return this.thermal.sync(this.claims, this.thermalPortions());
  }

  // [LAW:parse-dont-validate] [LAW:single-enforcer] Parse live entries at one
  // timeline cutoff so unmeasured and expired retiring entries are excluded by
  // return type across validation, configuration, and thermal synchronization.
  private liveEntriesAt(
    cutoff = this.processed,
  ): Array<readonly [K, LiveEntry<S>]> {
    const out: Array<readonly [K, LiveEntry<S>]> = [];
    for (const [key, entry] of this.entries) {
      if (entry.status === "unmeasured") continue;
      if (entry.status === "retiring" && entry.expires <= cutoff) continue;
      out.push([key, entry]);
    }
    return out;
  }

  private thermalPortions(
    cutoff = this.processed,
  ): Array<PortionThermalDescriptor<K>> {
    const out: Array<PortionThermalDescriptor<K>> = [];
    for (const [key, entry] of this.liveEntriesAt(cutoff)) {
      visitMaterial(entry, (p, status) =>
        out.push({
          partId: p.partId,
          key,
          status,
          interval: p.interval,
          mass: p.mass,
          area: p.area,
        }),
      );
    }
    for (const run of this.departures)
      for (const [key, entry] of run.supports()) {
        for (const p of matterPortions(entry.matter))
          out.push({
            partId: p.partId,
            key,
            status: "retiring",
            interval: p.interval,
            mass: p.mass,
            area: p.area,
            frozenSettings: entry.retiring.heat,
            departure: run.id,
          });
      }
    for (const shard of this.detachedShards) {
      if (!shard.thermalSettings) continue;
      const frag = shard.piece;
      out.push({
        partId: frag.partId,
        key: shard.key,
        status: "detached",
        interval: frag.interval,
        mass: frag.mass,
        area: frag.area,
        frozenSettings: shard.thermalSettings,
        departure: shard.departure,
      });
    }
    return out;
  }

  capture(at = this.hostMs): Snapshot<K, S> {
    // [LAW:decomposition] Rapier saves the interacting bodies and their
    // constraints. Keep only values and handles to reconnect Motion to them.
    const entries = new Map<K, SavedEntry<S>>();
    for (const [key, entry] of this.entries)
      entries.set(key, captureEntry(entry));
    const detached: Array<DetachedShard<K, S, SavedRigid>> =
      this.detachedShards.map((s) => ({ ...s, piece: s.piece.capture() }));
    const { selection, destination, queued } = this;
    const milestones = this.milestones.slice();
    const departures = this.departures.map((run) =>
      run.map((_, part) => ({
        ...part,
        grips: undefined,
        matter: captureMatter(part.matter),
      })),
    );
    const saved = {
      bytes: this.solver.takeSnapshot(),
      origin: this.origin.handle,
      nextPartId: this.nextPartId,
      pending: this.solids.contacts.capture(),
      exchanges: this.exchanges.slice(),
      fractures: this.fractures.slice(),
      elasticWork: this.elasticWork,
      driveWork: this.driveWork,
      captureWork: this.captureWork,
      dampingLoss: this.dampingLoss,
      air: this.air?.capture(),
      thermal: this.thermal.capture(),
    };
    const thermalBytes = this.thermal.byteLength;
    const joints = this.joints.capture();
    const claims = this.claims;
    const {
      date,
      processed,
      remainder,
      untilTick,
      simulated,
      accepted,
      timeline,
      omitted,
      pauses,
    } = this;
    return Object.freeze({
      byteLength:
        saved.bytes.byteLength + thermalBytes + (this.air?.byteLength ?? 0),
      open(now?: number) {
        const next = new Dynamics<K, S>(saved, timeline);
        try {
          next.claims = claims;
          if (claims.air) next.air = new AirGrid(claims.air.grid, saved.air);
          // [LAW:no-ambient-temporal-coupling] An edit keeps the live clock.
          // A restore anchors it at the saved instant. Both still owe the
          // solver the interval since its last display or input.
          next.date = now === undefined ? date : date.rebase(at, now);
          next.hostMs = now ?? at;
          next.processed = processed;
          next.remainder = remainder;
          next.untilTick = untilTick;
          next.simulated = simulated;
          next.accepted = accepted;
          next.omitted = omitted;
          next.pauses = pauses;
          next.selection = selection;
          next.destination = destination;
          next.queued = queued;
          next.milestones = milestones.slice();
          next.departures = departures.map((run) =>
            run.map((key, part) => ({
              ...part,
              grips: next.makeGrips(),
              matter: next.restoreMatter(
                key,
                part.sheet,
                part.properties,
                part.matter,
              ),
            })),
          );
          for (const [key, entry] of entries) next.reconnect(key, entry);
          next.reconnectDetached(detached);
          next.joints.restore(joints, claims.connections, (a) =>
            next.endpoint(a),
          );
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

  // [LAW:single-enforcer] Validate and compute physical rule diffs for one
  // live entry in one place so pre-advance tick splitting and post-advance
  // solver mutation cannot diverge.
  private diffEntry(key: K, entry: LiveEntry<S>, next: Claims<K>) {
    if (entry.matter.kind === "assembly" && entry.matter.pending)
      claimDelivery(next, key);
    const proposal = next.materials.get(key);
    if (proposal && !sameMaterial(proposal, entry.properties))
      throw new RuleConflict(
        String(key),
        `Cannot redefine live material on ${key}`,
      );
    const nextDrive = next.drives.get(key);
    if (entry.matter.kind === "elastic" && nextDrive)
      elasticDrive(key, nextDrive);
    if (proposal?.elastic) stiffness(proposal.elastic);
    const modulusChanged = Boolean(
      proposal?.elastic &&
      proposal.elastic.modulus !== entry.properties.elastic?.modulus,
    );
    const fractureChanged = Boolean(
      proposal &&
      (proposal.fracture?.strength !== entry.properties.fracture?.strength ||
        proposal.fracture?.toughness !== entry.properties.fracture?.toughness),
    );
    let driveToApply: Drive | undefined;
    let holdSpeed: Speed | undefined;
    let surfaceChange:
      | { readonly surface: ContactSurface | undefined }
      | undefined;
    const portions = originalPortions(entry.matter);
    // [LAW:no-ambient-temporal-coupling] Stock parameters apply only to
    // future admissions. Re-selecting stock must not split a live tick.
    const gatherChanged =
      typeof next.gatherings.get(key) !==
      typeof this.claims.gatherings.get(key);
    if (entry.status !== "retiring") {
      if (portions.length > 0) {
        const mobile = portions.some((p) => p.mobile);
        const drive = effectiveDrive(nextDrive, mobile),
          old = effectiveDrive(this.claims.drives.get(key), mobile);
        if (!sameDrive(drive, old)) {
          driveToApply = drive!;
        } else if (
          drive?.kind === "hold" &&
          old?.kind === "hold" &&
          drive.speed !== old.speed &&
          portions.some((p) => p.moving)
        ) {
          holdSpeed = drive.speed;
        }
      }
      const surface = next.solids.get(key);
      if (
        entry.status === "fitted" &&
        !sameSurface(surface, this.claims.solids.get(key))
      ) {
        surfaceChange = { surface };
      }
    }
    if (
      !gatherChanged &&
      !modulusChanged &&
      !fractureChanged &&
      !driveToApply &&
      holdSpeed === undefined &&
      !surfaceChange
    )
      return undefined;
    return {
      gatherChanged,
      proposal,
      modulusChanged,
      fractureChanged,
      driveToApply,
      holdSpeed,
      surfaceChange,
      portions,
    };
  }

  configure(now: number, next: Claims<K>) {
    const wasSimulated = this.simulated;
    const wasActive = this.active;
    const cutoff = Math.max(this.date.at(now), this.processed);
    const thermalConflict = this.thermal.validateClaims(
      next,
      this.thermalPortions(cutoff),
    );
    if (thermalConflict)
      throw new RuleConflict(thermalConflict.key, thermalConflict.message);

    // [LAW:no-ambient-temporal-coupling] Validate every proposed rule, setting,
    // and connection without capturing solver handles before advancing time:
    // a refused change leaves grips, time, and joints untouched, while an
    // accepted physical change advances simulated time first and then mutates
    // the live post-advance topology.
    let hasEntryChanges = false;
    let driveChanged = false;
    // [LAW:no-ambient-temporal-coupling] Changing observations needs a frame
    // even at rest, without splitting a physics tick or waking a body.
    let redraw =
      this.claims.observeTouches !== next.observeTouches ||
      !sameLighting(this.claims, next);
    for (const [key, entry] of this.liveEntriesAt(cutoff)) {
      const diff = this.diffEntry(key, entry, next);
      if (!diff) continue;
      hasEntryChanges = true;
      if (diff.driveToApply) driveChanged = true;
      if (diff.surfaceChange && next.observeTouches) redraw = true;
    }

    const jointsChanged = this.joints.wouldChange(
      this.claims.connections,
      next.connections,
      (a) => this.endpoint(a, next),
    );
    const airChanged = !sameAir(this.claims.air, next.air);
    const windChanged =
      airChanged ||
      this.claims.wind?.x !== next.wind?.x ||
      this.claims.wind?.y !== next.wind?.y ||
      this.claims.wind?.density !== next.wind?.density;
    const thermalInputChanged =
      windChanged || !sameThermalClaims(this.claims, next);
    const released = this.withdraw(now, (key) => next.grabs.has(key));
    const outletChanged = next.debrisBottom !== this.claims.debrisBottom;
    const physical =
      hasEntryChanges || jointsChanged || thermalInputChanged || outletChanged;
    // Retain declarative changes (including points awaiting their first
    // fit). Without a physics edit or release, preflight is already final.
    if (!physical && !released) {
      this.claims = next;
      return redraw;
    }
    if (!released) this.change(now);

    const retunedFractureKeys: K[] = [];
    for (const [key, entry] of this.liveEntriesAt(
      Math.max(cutoff, this.processed),
    )) {
      const diff = this.diffEntry(key, entry, next);
      if (!diff) continue;
      if (
        diff.gatherChanged &&
        !next.gatherings.has(key) &&
        openMatter(entry.matter)
      ) {
        this.releaseArrivals(key, entry, entry.matter);
        driveChanged = true;
      }
      if (diff.proposal && (diff.modulusChanged || diff.fractureChanged)) {
        if (entry.matter.kind === "elastic") {
          if (diff.modulusChanged && diff.proposal.elastic)
            this.elasticWork += entry.matter.strip.retune(
              diff.proposal.elastic,
            )();
          entry.properties = diff.proposal;
          if (diff.proposal.fracture) retunedFractureKeys.push(key);
        } else if (entry.matter.kind === "fractured") {
          const prevMod = entry.properties.elastic?.modulus;
          const nextMod = diff.proposal.elastic?.modulus;
          if (prevMod && nextMod && nextMod !== prevMod) {
            const ratio = nextMod / prevMod;
            for (const rem of entry.matter.remnants) {
              if (rem.state !== "propagating") continue;
              this.elasticWork += rem.storedElastic * (ratio - 1);
              rem.storedElastic *= ratio;
            }
          }
          entry.properties = diff.proposal;
        }
      }
      if (diff.driveToApply) {
        driveChanged = true;
        this.applyMatterDrive(key, entry.matter, diff.driveToApply);
        entry.grips.reconcile(attachedPortions(entry.matter));
      } else if (
        diff.holdSpeed !== undefined &&
        entry.matter.kind !== "elastic"
      ) {
        for (const p of rigidPortions(entry.matter))
          p.movePin(diff.holdSpeed, this.simulated);
      }
      if (diff.surfaceChange) {
        for (const p of diff.portions)
          p.expose(this.solids, key, diff.surfaceChange.surface);
        if (openMatter(entry.matter))
          this.exposeArrivals(
            key,
            entry.matter,
            contactSurface(next, key, entry.matter),
            entry.admission,
          );
      }
    }

    if (this.claims.air?.grid !== next.air?.grid)
      this.air = next.air ? new AirGrid(next.air.grid) : undefined;
    this.claims = next;
    if (windChanged) this.thermal.wakeParticles();
    let thermalChanged = this.syncTopology();
    const replaced: Elastic[] = [];
    for (const key of retunedFractureKeys) {
      const parent = this.tryInitiateRupture(
        key,
        this.simulated / unitsPerSecond,
      );
      if (parent) replaced.push(parent);
    }
    if (replaced.length)
      thermalChanged = this.syncTopology(replaced) || thermalChanged;
    const exported = this.finishBoundary();
    const progressed =
      this.simulated !== wasSimulated || this.active !== wasActive;
    return (
      released ||
      exported ||
      driveChanged ||
      redraw ||
      airChanged ||
      thermalChanged ||
      replaced.length > 0 ||
      progressed ||
      this.active
    );
  }

  // [LAW:parse-dont-validate] A connection point on attached material must
  // land on it, as a strike must. Unmeasured, coasting, or ruptured-away
  // material answers no end, which suspends the connection until it returns.
  private endpoint(
    { key, at }: Anchor<K>,
    claims = this.claims,
  ): EndpointReach {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" && entry?.status !== "clipped")
      return { kind: "awaiting" };
    // A later piece has greater depth when two faces share a cut edge.
    const portion = attachedPortions(entry.matter).findLast((p) =>
      p.covers(at),
    );
    if (!portion) {
      if (!openMatter(entry.matter)) return { kind: "missing" };
      // A receiving support can gain an endpoint during the solve.
      // Absent supports remain suspended until a future layout edit.
      return entry.status === "fitted" && claims.gatherings.has(key)
        ? { kind: "receiving" }
        : { kind: "awaiting" };
    }
    return { kind: "attached", endpoint: portion.endpoint(at) };
  }

  // [LAW:parse-dont-validate] A material point already lies on its portion.
  // Asking the portion's coverage again would be a second, rounder answer.
  pick({ key, partId, uv }: PickTarget<K>, id?: symbol): Grip | undefined {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" || !this.claims.grabs.has(key)) return;
    const host = attachedPortions(entry.matter).find(
      (p) => p.partId === partId,
    );
    return host?.dynamic
      ? entry.grips.pick(host, uv, (now) => this.change(now), id)
      : undefined;
  }

  grip(key: K, id: symbol): Grip | undefined {
    const entry = this.entries.get(key);
    if (entry?.status !== "fitted" || !this.claims.grabs.has(key)) return;
    return entry.grips.get(id, (now) => this.change(now));
  }

  heldGrips(): ReadonlySet<symbol> {
    const held = new Set<symbol>();
    for (const [key, entry] of this.entries)
      if (entry.status === "fitted" && this.claims.grabs.has(key))
        entry.grips.collectHeld(held);
    return held;
  }

  private withdraw(now: number, keep: (key: K) => boolean) {
    let changed = false;
    for (const key of this.claims.grabs) {
      if (keep(key)) continue;
      const entry = this.entries.get(key);
      if (entry?.status !== "fitted") continue;
      if (!changed && entry.grips.held) {
        this.change(now);
        changed = true;
      }
      entry.grips.clear();
    }
    return changed;
  }

  get moving() {
    if (this.air?.active(this.claims.air!.fans) || this.thermal.moving)
      return true;
    for (const [, entry] of this.supports()) {
      if (entry.status === "unmeasured") continue;
      if (
        originalPortions(entry.matter).some((p) => p.moving) ||
        (openMatter(entry.matter) &&
          entry.matter.arrivals.some((a) => a.piece.moving)) ||
        hasPropagatingRemnants(entry.matter)
      )
        return true;
    }
    for (const shard of this.detachedShards)
      if (shard.piece.moving) return true;
    return false;
  }

  get active() {
    return this.moving || this.thermal.active;
  }

  private admitTime(elapsed: number, mode: Advance) {
    if (this.suspended) return 0;
    return mode === "display" ? Math.min(elapsed, displayLimit) : elapsed;
  }

  // [LAW:no-ambient-temporal-coupling] Each input advances the old forces to
  // the host's current tick before the solver changes its material or goal.
  elapse(nowMs: number, mode: Advance = "display") {
    const instant = this.date.at(nowMs);
    this.hostMs = nowMs;
    const elapsed = instant - this.processed;
    const admitted = this.admitTime(elapsed, mode);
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
      this.accepted += this.remainder;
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
      entry.grips.clear();
      retireMatter(this.solver, entry.matter);
      this.entries.delete(key);
      expiredAny = true;
    }
    if (expiredAny) this.thermal.sync(this.claims, this.thermalPortions());
    return next;
  }

  // [LAW:single-enforcer] One boundary distributes a control's drive across
  // its portions by mass whenever a load is admitted, changed, retired or reclaimed.
  private applyMatterDrive(key: K, matter: Matter, drive: Drive, wake = true) {
    if (matter.kind === "elastic") {
      matter.strip.driveWith(elasticDrive(key, drive), wake);
      return;
    }
    const rigids = rigidPortions(matter);
    if (!rigids.length) return;
    const total = drive.kind === "drive" ? totalMass(rigids) : 0;
    for (const p of rigids) {
      const scaled: Drive =
        drive.kind === "drive" && total > 0
          ? {
              kind: "drive",
              x: (drive.x * p.mass) / total,
              y: (drive.y * p.mass) / total,
            }
          : drive;
      p.driveWith(scaled, wake);
    }
  }

  // [LAW:single-enforcer] A support in transit keeps its drive until
  // fracture. The new selection's claims can already reuse the same key.
  private driven(visit: (entry: AttachedEntry<S>, drive: Drive) => void) {
    for (const [key, drive] of this.claims.drives) {
      const entry = this.entries.get(key);
      if (entry?.status === "fitted" || entry?.status === "clipped")
        visit(entry, drive);
    }
    for (const run of this.departures)
      for (const [, part] of run.supports()) {
        const drive = part.retiring.drive;
        if (drive && !openMatter(part.matter)) visit(part, drive);
      }
  }

  // [LAW:one-source-of-truth] A pin arrival changes prescribed motion.
  // Rapier owns every collision within each resulting interval.
  private step(interval: number) {
    const end = this.simulated + interval;
    while (this.simulated < end) {
      let next = end;
      this.driven((entry, drive) => {
        if (drive.kind === "hold" && entry.matter.kind !== "elastic")
          for (const body of rigidPortions(entry.matter))
            next = Math.min(next, body.arrival);
      });
      this.accepted += next - this.simulated;
      this.integrate(this.simulated, next - this.simulated);
      this.simulated = next;
      this.driven((entry, drive) => {
        if (drive.kind === "hold" && entry.matter.kind !== "elastic")
          for (const body of rigidPortions(entry.matter)) body.arrive(next);
      });
      this.finishBoundary();
    }
  }

  private dampingSources() {
    const jointSources = this.joints.dampingSources;
    if (!this.solver.softBodies.len()) return jointSources;
    const sources: Array<{
      readonly kind: "deformation" | "damping";
      readonly participantGroups: ReadonlyArray<readonly number[]>;
      readonly readPower: () => number;
    }> = [];
    for (const [, entry] of this.supports()) {
      if (entry.status !== "unmeasured" && entry.matter.kind === "elastic") {
        const { strip } = entry.matter;
        sources.push({
          kind: "deformation",
          participantGroups: [[strip.partId]],
          readPower: () => strip.dragPower(),
        });
      }
    }
    sources.push(...jointSources);
    return sources;
  }

  private shardLayerId(key: K, sheet: S): symbol {
    let byKey = this.shardLayers.get(sheet);
    if (!byKey) {
      byKey = new Map();
      this.shardLayers.set(sheet, byKey);
    }
    let id = byKey.get(key);
    if (!id) {
      id = Symbol("debris");
      byKey.set(key, id);
    }
    return id;
  }

  // [LAW:one-source-of-truth] A departing support already took its imprint.
  // Later splits must not resample lettering at a different physical date.
  private imprint(entry: LiveEntry<S>) {
    if (entry.retiring) return entry.sheet;
    let sheet = entry.sheet;
    let earlier = entry.status === "fitted" ? entry.earlier : undefined;
    while (earlier && this.accepted < earlier.until) {
      sheet = earlier.sheet;
      earlier = earlier.previous;
    }
    return this.timeline?.freeze(sheet, this.accepted) ?? sheet;
  }

  private releaseShards(key: K, entry: LiveEntry<S>, pieces: readonly Rigid[]) {
    if (!pieces.length) return;
    const visible = entry.status === "fitted";
    const solidSurface = visible
      ? detachedSurface(
          entry.retiring?.surface ??
            contactSurface(this.claims, key, entry.matter),
        )
      : undefined;
    const exposure: ShardExposure<S> = {
      state: visible ? "visible" : "clipped",
      sheet: this.imprint(entry),
    };
    const thermalSettings =
      entry.retiring?.heat ?? this.claims.thermals.get(key);
    for (const piece of pieces) {
      piece.driveWith(unconstrained, false);
      piece.expose(this.solids, key, solidSurface);
      this.detachedShards.push({
        key,
        departure: entry.retiring?.id,
        admission: entry.admission,
        exposure,
        thermalSettings,
        piece,
      });
    }
  }

  private revealClippedShards(
    key: K,
    admission: symbol,
    solidSurface: ContactSurface | undefined,
  ) {
    const surface = detachedSurface(solidSurface);
    this.detachedShards = this.detachedShards.map((shard) => {
      if (
        shard.key !== key ||
        shard.admission !== admission ||
        shard.exposure.state !== "clipped"
      )
        return shard;
      shard.piece.expose(this.solids, key, surface);
      return {
        ...shard,
        exposure: {
          state: "visible",
          sheet: shard.exposure.sheet,
        },
      };
    });
  }

  private faces(
    sheet: S,
    properties: MaterialProperties,
    arrivals: Array<Arrival<Rigid>> = [],
  ) {
    const issued = new Set(arrivals.map((a) => a.piece.original.interval[0]));
    return cut(sheet, properties.cuts)
      .filter((c) => !issued.has(c.interval[0]))
      .map((shape) => ({
        shape,
        backing: receivingFace(this.solver, shape, sheet).handle,
      }));
  }

  private report(departure: symbol, kind: Milestone["kind"]) {
    this.milestones.push({
      departure,
      kind,
      time: this.simulated / unitsPerSecond,
    });
  }

  afterAssembly(now: number, press: Press) {
    this.change(now);
    if (this.selection !== "live")
      throw new MotionError("No live selection to retire");
    this.queued = press;
    this.finishBoundary();
  }

  private replaceLayout(empty: boolean) {
    const choice = this.claims.transition;
    const initial = this.selection === "initial";
    const live = this.selection === "live";
    this.destination = undefined;
    this.queued = undefined;
    if (!initial) {
      const run = live ? this.depart(choice?.exit) : undefined;
      this.entries.clear();
      if (
        !empty &&
        (choice?.enter || run || this.departures.some(hasSupports))
      ) {
        const supply = choice?.enter ?? "instant";
        this.destination = run
          ? {
              supply,
              wait: {
                id: run.id,
                gate: choice && "gate" in choice ? choice.gate : "firstOpening",
                opened: false,
              },
            }
          : { supply };
      }
    }
    this.selection = empty ? "empty" : "live";
  }

  // [LAW:no-ambient-temporal-coupling] Take the imprint here, at retirement.
  // Approaches lose their springs. Seats keep their locks until their own
  // press reaches them. No cut is manufactured to complete a partial badge.
  private depart(press: Press | undefined) {
    const id = Symbol("departure");
    const groups = new Map<K, Array<Pressed<S>>>();
    this.joints.sync(new Map(), (a) => this.endpoint(a));
    for (const [key, entry] of this.entries) {
      if (entry.status === "unmeasured") continue;
      entry.grips.clear();
      if (entry.status === "retiring") {
        retireMatter(this.solver, entry.matter);
        this.entries.delete(key);
        continue;
      }
      const { matter, properties } = entry;
      const surface = this.claims.solids.get(key) ?? backingSurface;
      const heat = this.claims.thermals.get(key) ?? cooling;
      const portions: Matter[] = [];
      if (openMatter(matter)) {
        if (matter.kind === "assembly") dropFaces(this.solver, matter);
        matter.arrivals = matter.arrivals.filter((arrival) => {
          if (arrival.attachment.kind === "seated") return true;
          detach(this.solver, arrival.attachment);
          arrival.piece.wake();
          this.releaseShards(key, entry, [arrival.piece]);
          return false;
        });
      }
      if (!press || this.claims.instant.has(key)) {
        if (matter.kind === "fractured")
          this.releaseRemnants(key, entry, matter);
        retireMatter(this.solver, matter);
        continue;
      }
      if (openMatter(matter)) {
        for (const arrival of matter.arrivals)
          portions.push({ kind: "assembly", arrivals: [arrival] });
        if (matter.kind === "fractured" && matter.remnants.length) {
          // Already broken supports bypass the press. Withdraw the load
          // Rapier retained from their last live split.
          this.applyMatterDrive(key, matter, unconstrained);
          portions.push({ ...matter, arrivals: [] });
        }
      } else if (matter.kind === "rigid") {
        for (const piece of matter.pieces)
          portions.push({ kind: "rigid", pieces: [piece] });
      } else portions.push(matter);
      const sheet = this.imprint(entry);
      const parts = portions.map((portion): Pressed<S> => {
        const frozen: Frozen = {
          drive: this.claims.drives.get(key),
          id,
          heat,
          surface,
          speed: press.speed,
        };
        if (entry.status === "fitted") {
          for (const body of originalPortions(portion))
            body.expose(this.solids, key, surface);
          if (openMatter(portion))
            this.exposeArrivals(key, portion, surface, entry.admission);
        }
        return {
          admission: Symbol("retiring layer"),
          sheet,
          status: entry.status,
          grips: this.makeGrips(),
          retiring: frozen,
          properties: {
            ...properties,
            elastic: properties.elastic ?? pressedSheet,
            fracture: properties.fracture ?? brittle,
          },
          matter: portion,
        };
      });
      if (parts.length) {
        // Clearance may have supplied the right cut before the left.
        const end = (part: Pressed<S>) =>
          Math.max(...matterPortions(part.matter).map((p) => p.interval[1]));
        groups.set(
          key,
          parts.sort((a, b) => end(a) - end(b)),
        );
      }
      entry.matter = { kind: "assembly", arrivals: [] };
    }
    if (!press) return;
    // [LAW:one-source-of-truth] Tag only the heat this departure observes.
    // The world already owns every loose body, including earlier admissions.
    this.detachedShards = this.detachedShards.map((shard) => {
      if (shard.departure) return shard;
      const current = this.entries.get(shard.key);
      return current &&
        current.status !== "unmeasured" &&
        current.admission === shard.admission
        ? { ...shard, departure: id }
        : shard;
    });
    const run = Departure.layout(id, press, groups);
    this.departures.push(run);
    this.report(id, "retirement");
    return run;
  }

  private press(key: K, part: Pressed<S>, load: Press, replaced: Portion[]) {
    const { matter, properties } = part;
    if (matter.kind === "fractured") return true;
    const time = this.simulated / unitsPerSecond;
    const { elastic, fracture } = properties;
    if (matter.kind === "elastic") {
      const { strip } = matter;
      const uv: Vec = [0.5, 0.5];
      const density = strip.mass / strip.area;
      const gauge = Math.min(...strip.lattice.size);
      const plug = Math.min(strip.mass, density * gauge * gauge);
      const push = impulse(
        0,
        (-load.pressure * plug) /
          Math.sqrt((elastic.modulus * density) / elastic.depth),
      );
      const prior = strip.fractureState().kin.totalKineticEnergy;
      strip.impulse(uv, push);
      this.driveWork += strip.fractureState().kin.totalKineticEnergy - prior;
      const parent = this.tryInitiateRupture(
        key,
        time,
        { uv, impulse: push },
        [],
        undefined,
        part,
      );
      if (!parent) return false;
      replaced.push(parent);
      return true;
    }
    const piece =
      matter.kind === "rigid" ? matter.pieces[0]! : matter.arrivals[0]!.piece;
    const strike = compress(
      String(key),
      piece,
      load.pressure,
      elastic,
      fracture,
    );
    if (!strike) return false;
    const result = this.commitSplit(
      key,
      part,
      piece.measured,
      elastic,
      fracture,
      time,
      strike.coreRadius,
      strike.carrier,
      [],
    );
    if (!result) return false;
    this.driveWork += strike.work;
    if (matter.kind === "assembly")
      detach(this.solver, matter.arrivals[0]!.attachment);
    part.matter = {
      kind: "fractured",
      tip: rightEdge(strike.carrier.remnant.cells),
      admittedSheet: piece.measured,
      epicentrePx: strike.carrier.epicentrePx,
      startTime: time,
      frontSpeed: strike.frontSpeed * load.speed,
      coreRadius: strike.coreRadius,
      remnants: result.remnants,
      arrivals: [],
    };
    replaced.push(piece);
    this.releaseShards(key, part, result.detached);
    return true;
  }

  private settled() {
    for (const entry of this.entries.values()) {
      if (entry.status !== "fitted" || !openMatter(entry.matter)) continue;
      if (!seated(entry.matter)) return false;
    }
    return true;
  }

  // [LAW:no-ambient-temporal-coupling] Input can release sleeping matter
  // without a future tick. Resolve the outlet before checking clearance.
  private finishBoundary(): boolean {
    let exported = this.collectDebris();
    // A strike can free a group already outside the world. Resolve its
    // release before using the tip or reporting cold at this same instant.
    while (this.pressRows() && this.collectDebris()) exported = true;
    this.observeDepartures();
    if (this.destination) this.receive(this.destination);
    // Zero-offset stock can lock in receive at this very same date.
    if (this.queued && this.settled()) {
      this.depart(this.queued);
      this.destination = undefined;
      this.queued = undefined;
      this.selection = "departed";
      this.syncTopology();
      return this.finishBoundary() || exported;
    }
    return exported;
  }

  private pressRows() {
    if (!this.departures.length) return false;
    const replaced: Portion[] = [];
    for (const run of this.departures) {
      const last = run.advance(
        (key, part) => this.press(key, part, run.press, replaced),
        passedTip,
      );
      if (last) this.report(run.id, "lastBreak");
    }
    if (replaced.length) this.syncTopology(replaced);
    return replaced.length > 0;
  }

  private observeDepartures() {
    if (!this.departures.length) return;
    this.departures = this.departures.filter((run) => {
      if (this.thermal.hot(run.id) || hasSupports(run)) return true;
      if (!run.lastBreak) return this.destination?.wait?.id === run.id;
      this.report(run.id, "cold");
      return false;
    });
  }

  private exportPiece(key: K, piece: Portion, storedElastic: number) {
    const outgoing = piece.outgoing();
    this.exchanges.push({
      key,
      interval: piece.interval,
      time: this.simulated / unitsPerSecond,
      outgoing: {
        destination: "spent",
        ...outgoing,
        energy: outgoing.energy + storedElastic,
      },
      impulse: [0, 0],
      angularImpulse: 0,
      work: 0,
      heat: 0,
    });
    piece.retire();
  }

  // [LAW:single-enforcer] Free matter leaves through a physical boundary.
  // A camera crop, a cold gate and a stalled press have no say in its lifetime.
  private collectDebris() {
    const shards = this.detachedShards;
    if (!shards.length && !this.departures.length) return false;
    const bottom = this.claims.debrisBottom;
    this.solver.propagateModifiedBodyPositionsToColliders();
    const centre = { x: 0, y: 0 };
    let changed = false;
    const leaves = (key: K, piece: Portion, storedElastic = 0) => {
      if (!piece.below(bottom, centre)) return false;
      this.exportPiece(key, piece, storedElastic);
      changed = true;
      return true;
    };
    let kept = 0;
    for (const shard of shards)
      if (!leaves(shard.key, shard.piece)) shards[kept++] = shard;
    shards.length = kept;

    // An unrestricted load can fall away even if the strike failed.
    for (const run of this.departures) {
      run.release((key, { matter, retiring }) => {
        // A free group may still carry a crack front across the outlet.
        // Keep the struck part's tip record after the group leaves.
        if (matter.kind === "fractured") {
          const { remnants } = matter;
          let retained = 0;
          for (const rem of remnants)
            if (
              rem.state === "anchored" ||
              rem.rigid.held ||
              !leaves(key, rem.rigid, rem.storedElastic)
            )
              remnants[retained++] = rem;
          remnants.length = retained;
          return false;
        }
        if (matter.kind === "rigid") {
          const piece = matter.pieces[0]!;
          return (
            piece.dynamic &&
            retiring.drive?.kind !== "follow" &&
            leaves(key, piece)
          );
        }
        return matter.kind === "elastic" && leaves(key, matter.strip);
      });
    }
    if (changed) this.thermal.sync(this.claims, this.thermalPortions());
    return changed;
  }

  private receive({ supply, wait }: Destination) {
    const owner = wait && this.departures.find((run) => run.id === wait.id);
    const ready =
      !wait ||
      !owner ||
      wait.gate === "firstOpening" ||
      (wait.gate === "lastBreak" && owner.lastBreak);
    if (!ready && wait?.opened) return;
    const candidates = [];
    for (const [key, entry] of this.entries) {
      if (
        entry.status !== "fitted" ||
        entry.matter.kind !== "assembly" ||
        !entry.matter.pending
      )
        continue;
      const { matter, sheet, admission, properties } = entry;
      for (const face of entry.matter.pending)
        candidates.push({
          key,
          matter,
          sheet,
          properties,
          admission,
          shape: face.shape,
          backing: this.solver.getCollider(face.backing),
        });
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => a.sheet.originPx[0] - b.sheet.originPx[0]);
    const clear = this.solids.clearSeats(candidates);
    if (!clear.length) return;
    if (wait && !wait.opened) {
      this.report(wait.id, "firstOpening");
      this.destination = { supply, wait: { ...wait, opened: true } };
    }
    if (!ready) return;
    this.destination = { supply };
    const issued = new Set<number>();
    const changed = new Set<Assembly>();
    for (const { key, matter, sheet, shape, properties, backing } of clear) {
      issued.add(backing.handle);
      this.solver.removeCollider(backing, false);
      changed.add(matter);
      this.issue(
        key,
        sheet,
        properties,
        matter,
        shape,
        supply === "instant" ? { from: "layout", offset: [0, 0] } : supply,
        this.claims.solids.get(key) ?? backingSurface,
      );
    }
    for (const matter of changed)
      matter.pending = matter.pending!.filter((f) => !issued.has(f.backing));
    this.syncTopology();
    if (supply === "instant" || (!supply.offset[0] && !supply.offset[1])) {
      // The newly admitted body has a pose before its collider does.
      this.solver.propagateModifiedBodyPositionsToColliders();
      this.seatArrivals();
    }
  }

  private issue(
    key: K,
    sheet: S,
    properties: MaterialProperties,
    matter: Assembly,
    shape: Cut,
    supply: Stock,
    surface: ContactSurface | undefined,
  ) {
    const id = this.nextPartId++;
    const piece = new Rigid(this.solver, sheet, {
      partId: id,
      pieceId: id,
      shape,
      offset: supply.offset,
      density: properties.density,
      body: RigidBodyDesc.dynamic().setCcdEnabled(true),
    });
    matter.arrivals.push({
      piece,
      attachment: attract(this.solver, this.origin, piece, sheet),
    });
    this.exchanges.push({
      key,
      interval: [...piece.interval],
      time: this.simulated / unitsPerSecond,
      incoming: { source: supply.from, ...transport(piece, piece) },
      impulse: [0, 0],
      angularImpulse: 0,
      work: 0,
      heat: 0,
    });
    piece.expose(this.solids, key, detachedSurface(surface));
  }

  private supply(
    key: K,
    sheet: S,
    properties: MaterialProperties,
    supply: MaterialSupply,
  ): Assembly {
    const matter: Assembly = { kind: "assembly", arrivals: [] };
    if (supply === "recover") return matter;
    const start = this.exchanges.length;
    try {
      for (const shape of cut(sheet, properties.cuts)) {
        this.issue(
          key,
          sheet,
          properties,
          matter,
          shape,
          supply,
          this.claims.solids.get(key),
        );
      }
      return matter;
    } catch (error) {
      retireMatter(this.solver, matter);
      this.exchanges.length = start;
      throw error;
    }
  }

  // [LAW:single-enforcer] A progressing fracture still splits on the
  // admitted sheet. The current ink on a loose chip need not describe
  // its collider. Refit late releases and existing arrivals identically.
  private fitArrival(key: K, matter: OpenMatter, piece: Rigid, sheet: S) {
    if (refit(piece.measured, sheet) !== "shape") return true;
    const shape =
      matter.kind === "assembly"
        ? cutInterval(sheet, piece.original.interval)
        : refitChip(piece.original, sheet);
    if (!shape) return false;
    this.exchange(key, piece, sheet, {
      shape,
      prior: piece.measured,
      drive: unconstrained,
    });
    return true;
  }

  // [LAW:one-source-of-truth] A fracture assigns the exact cut once. Only
  // the admission that lost it can reclaim it, without reseeding or matching
  // horizontal intervals (which can be identical for different cells).
  private recover() {
    this.detachedShards = this.detachedShards.filter((shard) => {
      const { key, admission, piece, thermalSettings } = shard;
      if (this.claims.gatherings.get(key) !== "recover") return true;
      const entry = this.entries.get(key);
      if (
        entry?.status !== "fitted" ||
        entry.admission !== admission ||
        !openMatter(entry.matter) ||
        thermalSettings?.specificHeat !==
          this.claims.thermals.get(key)?.specificHeat ||
        !this.fitArrival(key, entry.matter, piece, entry.sheet)
      )
        return true;
      piece.useFittedCut();
      piece.expose(
        this.solids,
        key,
        detachedSurface(this.claims.solids.get(key)),
      );
      entry.matter.arrivals.push({
        piece,
        attachment: attract(this.solver, this.origin, piece, entry.sheet),
      });
      return false;
    });
  }

  private releaseRemnants(
    key: K,
    entry: LiveEntry<S>,
    matter: FracturedMatter,
  ) {
    const released = matter.remnants.map((r) => this.arrestRemnant(r).rigid);
    matter.remnants = [];
    entry.grips.clear();
    this.releaseShards(key, entry, released);
  }

  private releaseArrivals(key: K, entry: LiveEntry<S>, matter: OpenMatter) {
    const released = matter.arrivals.splice(0).map(({ piece, attachment }) => {
      detach(this.solver, attachment);
      // Native joint removal queues a wake for the next solve. A sleeping
      // assembly must schedule that solve even when nothing else is active.
      piece.wake();
      return piece;
    });
    entry.grips.reconcile(originalPortions(matter));
    this.releaseShards(key, entry, released);
  }

  private exposeArrivals(
    key: K,
    matter: OpenMatter,
    surface: ContactSurface | undefined,
    admission: symbol,
  ) {
    const loose = detachedSurface(surface);
    for (const { piece, attachment } of matter.arrivals)
      piece.expose(
        this.solids,
        key,
        attachment.kind === "seated" && surface
          ? { ...surface, fragment: { ...attachment, admission } }
          : loose,
      );
  }

  private refitArrivals(
    key: K,
    matter: OpenMatter,
    prior: LiveEntry<S>,
    sheet: S,
    surface: ContactSurface | undefined,
  ) {
    const delta = refit(prior.sheet, sheet);
    const lost: Rigid[] = [];
    const loose = detachedSurface(surface);
    const retained = matter.arrivals.filter((arrival) => {
      const { piece, attachment } = arrival;
      if (attachment.kind === "approach" && delta !== "shape") {
        if (delta === "ink") piece.wake();
        else {
          arrival.attachment = attract(
            this.solver,
            this.origin,
            piece,
            sheet,
            attachment,
          );
          // Moving an exposed destination leaves the collider and its
          // cached contact manifolds untouched.
          if (prior.status === "fitted") return true;
        }
      } else {
        detach(this.solver, attachment);
        if (delta === "shape" && !this.fitArrival(key, matter, piece, sheet)) {
          piece.wake();
          lost.push(piece);
          return false;
        }
        arrival.attachment = attract(this.solver, this.origin, piece, sheet);
      }
      piece.expose(this.solids, key, loose);
      return true;
    });
    if (lost.length) {
      matter.arrivals = retained;
      this.releaseShards(key, prior, lost);
    }
  }

  private refreshRemnantDrive(key: K, fractured: FracturedMatter) {
    if (!fractured.remnants.length) return;
    const drive = effectiveDrive(this.claims.drives.get(key), true);
    if (drive && drive.kind !== "free")
      this.applyMatterDrive(key, fractured, drive, false);
  }

  // [LAW:parse-dont-validate] Transition a propagating remnant to anchored
  // once its wave finishes or arrests, flushing storedElastic to heat and
  // eliminating storedElastic from the type so double-dissipation is impossible.
  private arrestRemnant(rem: Remnant): {
    readonly state: "anchored";
    readonly rigid: Rigid;
  } {
    if (rem.state === "propagating" && rem.storedElastic > 0) {
      this.thermal.convertDissipation(
        "deformation",
        [[rem.rigid.partId]],
        new DissipationBudget(rem.storedElastic),
      );
    }
    return { state: "anchored", rigid: rem.rigid };
  }

  // [LAW:types-are-the-program] An anchored remnant stays on the control only
  // while physically held by a joint or active grip; otherwise it detaches.
  private releaseUnanchoredRemnants(): boolean {
    let changed = false;
    for (const [key, entry] of this.supports()) {
      if (
        (entry.status !== "fitted" && entry.status !== "clipped") ||
        entry.matter.kind !== "fractured" ||
        !entry.matter.remnants.length
      )
        continue;
      const kept: Remnant[] = [];
      const released: Rigid[] = [];
      for (const rem of entry.matter.remnants) {
        if (attached(rem)) kept.push(rem);
        else released.push(rem.rigid);
      }
      if (released.length > 0) {
        changed = true;
        entry.matter.remnants = kept;
        entry.grips.reconcile(attachedPortions(entry.matter));
        this.releaseShards(key, entry, released);
        if (!entry.retiring) this.refreshRemnantDrive(key, entry.matter);
      }
    }
    return changed;
  }

  // [LAW:single-enforcer] Commit one split result uniformly across initial
  // elastic rupture and progressive remnant propagation.
  private commitSplit(
    key: K,
    entry: AttachedEntry<S>,
    ruptureSheet: Bounds,
    elasticLaw: Elasticity,
    fractureLaw: FractureSettings,
    timeSeconds: number,
    frontRadius: number,
    carrier: SplitCarrier<Rigid>,
    contactTickets: readonly ContactLossTicket[],
    partReplacements?: Map<number, readonly number[]>,
  ): SplitResult<K, Rigid> | undefined {
    const parent =
      carrier.kind === "elastic" ? carrier.strip : carrier.remnant.rigid;
    const visible = entry.status === "fitted";
    const result = executeSplit({
      key,
      time: timeSeconds,
      frontRadius,
      sizePx: ruptureSheet.sizePx,
      remnantStatus: entry.status,
      elasticLaw,
      fractureLaw,
      carrier,
      contactTickets,
      spawnRigid: (shape, mass, isRemnant) => {
        const partId = this.nextPartId++;
        return new Rigid(this.solver, ruptureSheet, {
          partId,
          pieceId: isRemnant ? parent.pieceId : partId,
          shape,
          mass,
          body: RigidBodyDesc.dynamic().setCcdEnabled(true),
        });
      },
    });
    if (!result) return undefined;
    // Register only accepted children. releaseShards exposes detached pieces
    // with the surface they keep after the parent changes or disappears.
    const changedShape = refit(ruptureSheet, entry.sheet) === "shape";
    for (const { rigid } of result.remnants) {
      if (changedShape) rigid.rebindSheetFaces(entry.sheet);
      if (visible)
        rigid.expose(
          this.solids,
          key,
          entry.retiring?.surface ?? this.claims.solids.get(key),
        );
    }
    partReplacements?.set(parent.partId, result.childPartIds);
    this.thermal.splitPortion(
      parent.partId,
      result.thermalChildren,
      result.heatBudget,
    );
    this.fractures.push(result.fracture);
    return result;
  }

  private tryInitiateRupture(
    key: K,
    timeSeconds: number,
    strike?: StrikeStimulus,
    contactTickets: readonly ContactLossTicket[] = [],
    partReplacements?: Map<number, readonly number[]>,
    entry = this.entries.get(key),
  ): Elastic | undefined {
    if (
      (entry?.status !== "fitted" && entry?.status !== "clipped") ||
      entry.matter.kind !== "elastic"
    )
      return;
    const { strip } = entry.matter;
    const { elastic, fracture } = entry.properties;
    if (!elastic || !fracture) return;

    const ruptureSheet = strip.admittedSheet;
    const candidate = evaluateInitiation(
      String(key),
      strip,
      elastic,
      fracture,
      strike,
      contactTickets,
    );
    if (!candidate) return;

    const result = this.commitSplit(
      key,
      entry,
      ruptureSheet,
      elastic,
      fracture,
      timeSeconds,
      candidate.coreRadius,
      candidate,
      candidate.tickets,
      partReplacements,
    );
    if (!result) return;

    const fractured: FracturedMatter = {
      kind: "fractured",
      tip: rightEdge(candidate.pattern.cells),
      admittedSheet: ruptureSheet,
      epicentrePx: candidate.epicentrePx,
      startTime: timeSeconds,
      frontSpeed: candidate.frontSpeed * (entry.retiring?.speed ?? 1),
      coreRadius: candidate.coreRadius,
      remnants: result.remnants,
      arrivals: [],
    };
    entry.matter = fractured;
    entry.grips.reconcile(result.remnants.map((r) => r.rigid));
    this.releaseShards(key, entry, result.detached);
    if (!entry.retiring) this.refreshRemnantDrive(key, fractured);
    return strip;
  }

  private *supports(): Generator<readonly [K, Entry<S>]> {
    yield* this.entries;
    for (const run of this.departures) yield* run.supports();
  }

  private advanceFractures(
    timeSeconds: number,
    contactTickets: readonly ContactLossTicket[],
    partReplacements: Map<number, readonly number[]>,
  ) {
    const replaced: Portion[] = [];
    let arrested = false;

    // Index only material that can still break. A contact between two
    // breakable parts references one budget from both adjacency lists.
    const incident = new Map<number, ContactLossTicket[]>();
    for (const [, entry] of this.supports()) {
      if (entry.status !== "fitted" && entry.status !== "clipped") continue;
      if (entry.earlier && this.accepted >= entry.earlier.until)
        entry.earlier = undefined;
      if (!entry.properties.fracture) continue;
      const { matter } = entry;
      if (matter.kind === "elastic") incident.set(matter.strip.partId, []);
      if (matter.kind === "fractured")
        for (const rem of matter.remnants)
          if (rem.state === "propagating") incident.set(rem.rigid.partId, []);
    }
    if (incident.size)
      for (const ticket of contactTickets) {
        incident.get(ticket.partA)?.push(ticket);
        incident.get(ticket.partB)?.push(ticket);
      }

    for (const [key, entry] of this.supports()) {
      if (
        (entry.status !== "fitted" && entry.status !== "clipped") ||
        entry.matter.kind !== "fractured" ||
        !hasPropagatingRemnants(entry.matter)
      )
        continue;
      const fractured = entry.matter;
      const { elastic, fracture } = entry.properties;
      if (!elastic || !fracture) {
        fractured.remnants = fractured.remnants.map((r) =>
          this.arrestRemnant(r),
        );
        arrested = true;
        continue;
      }

      const frontRadius =
        fractured.coreRadius +
        fractured.frontSpeed * Math.max(0, timeSeconds - fractured.startTime);
      const nextRemnants: Remnant[] = [];
      const newlyDetached: Rigid[] = [];
      const before = replaced.length;

      for (const rem of fractured.remnants) {
        if (
          rem.state === "anchored" ||
          !rem.cells.some((c) => c.epicentreDist <= frontRadius)
        ) {
          nextRemnants.push(rem);
          continue;
        }
        const res = this.commitSplit(
          key,
          entry,
          fractured.admittedSheet,
          elastic,
          fracture,
          timeSeconds,
          frontRadius,
          { kind: "remnant", remnant: rem, epicentrePx: fractured.epicentrePx },
          incident.get(rem.rigid.partId) ?? [],
          partReplacements,
        );
        if (!res) {
          nextRemnants.push(this.arrestRemnant(rem));
          arrested = true;
          continue;
        }
        replaced.push(rem.rigid);
        newlyDetached.push(...res.detached);
        nextRemnants.push(...res.remnants);
      }

      fractured.remnants = nextRemnants;
      if (replaced.length !== before) {
        entry.grips.reconcile(attachedPortions(fractured));
        this.releaseShards(key, entry, newlyDetached);
        if (!entry.retiring) this.refreshRemnantDrive(key, fractured);
      }
    }

    for (const [key, entry] of this.entries) {
      if (entry.status !== "fitted" && entry.status !== "clipped") continue;
      if (entry.matter.kind !== "elastic") continue;
      const parent = this.tryInitiateRupture(
        key,
        timeSeconds,
        undefined,
        incident.get(entry.matter.strip.partId),
        partReplacements,
      );
      if (parent) replaced.push(parent);
    }

    // Grip and rule removals release their remnants at the edit boundary.
    // Only a split or arrest can change a remnant's support during a step.
    if (arrested || replaced.length) this.syncTopology(replaced);
  }

  private approach() {
    // [LAW:one-source-of-truth] Gravity and solved contacts are the only
    // other external loads before a lock. Measure net work over the full
    // accepted interval, including angular motion and viscous losses.
    const work: Array<() => number> = [];
    for (const entry of this.entries.values()) {
      if (entry.status === "unmeasured" || !openMatter(entry.matter)) continue;
      for (const { piece, attachment } of entry.matter.arrivals) {
        if (attachment.kind === "seated") continue;
        const before = piece.kineticEnergy;
        const y = piece.body.worldCom().y;
        work.push(
          () =>
            piece.kineticEnergy -
            before -
            piece.mass * gravity * (piece.body.worldCom().y - y) -
            this.solids.contactWork(piece.body.collider(0)),
        );
      }
    }
    return work;
  }

  private seatArrivals() {
    const candidates: Array<Candidate & { key: K; admission: symbol }> = [];
    for (const [key, entry] of this.entries) {
      if (entry.status !== "fitted" || !openMatter(entry.matter)) continue;
      for (const arrival of entry.matter.arrivals) {
        const ready = candidate(this.solver, this.origin, arrival, (seat) =>
          arrival.piece.expose(this.solids, key, {
            ...(this.claims.solids.get(key) ?? backingSurface),
            fragment: { ...seat, admission: entry.admission },
          }),
        );
        if (ready)
          candidates.push({ ...ready, key, admission: entry.admission });
      }
    }
    if (!candidates.length) return;
    const clear = this.solids.clearSeats(candidates);
    for (const seat of clear) seat.seat();
    if (clear.length) this.syncTopology();
  }

  private boundaries() {
    if (this.air) {
      this.air.begin();
      for (const [, entry] of this.supports()) {
        if (entry.status === "unmeasured" || entry.matter.kind === "elastic")
          continue;
        for (const rigid of rigidPortions(entry.matter))
          rigid.displace(this.air);
        if (openMatter(entry.matter))
          for (const { piece } of entry.matter.arrivals)
            piece.displace(this.air);
      }
      for (const shard of this.detachedShards) shard.piece.displace(this.air);
    }
    return this.air;
  }

  private integrate(start: number, interval: number) {
    const elapsed = interval / unitsPerSecond;
    if (!this.moving) {
      if (this.thermal.active) this.thermal.step(elapsed);
      return;
    }
    const time = start / unitsPerSecond;
    const work: Array<(elapsed: number) => number> = [];
    this.driven((entry, drive) => {
      if (drive.kind === "follow" && entry.matter.kind !== "elastic") {
        for (const body of rigidPortions(entry.matter)) body.follow();
      }
      if (drive.kind === "drive") {
        if (entry.matter.kind === "elastic") {
          const sample = entry.matter.strip.drive();
          if (sample) work.push(sample);
        } else {
          const rigids = rigidPortions(entry.matter);
          if (totalMass(rigids) > 0) {
            for (const body of rigids) {
              const sample = body.drive();
              if (sample) work.push(sample);
            }
          }
        }
      }
    });
    const sources = this.dampingSources();
    const beforePowers = sources.length
      ? sources.map((s) => s.readPower())
      : undefined;
    const air = this.boundaries();
    if (air) {
      air.drive(this.claims.air!.fans, elapsed);
    }
    this.thermal.advanceParticles(elapsed, this.claims.wind, this.air);
    this.air?.advance(elapsed);
    // [LAW:one-source-of-truth] Air already applied and accounted for its
    // impulses. Measure capture only over the ensuing constrained solve.
    const capture =
      this.claims.gatherings.size || this.destination
        ? this.approach()
        : undefined;
    const contactTickets = this.solids.step(time, elapsed);
    if (capture) for (const cost of capture) this.captureWork += cost();
    for (const cost of work) this.driveWork += cost(elapsed);
    if (beforePowers) {
      for (const [index, source] of sources.entries()) {
        const loss =
          ((beforePowers[index]! + source.readPower()) * elapsed) / 2;
        this.dampingLoss += loss;
        if (loss > 0)
          this.thermal.convertDissipation(
            source.kind,
            source.participantGroups,
            new DissipationBudget(loss),
          );
      }
    }
    const timeAfterStep = time + elapsed;
    const partReplacements = new Map<number, readonly number[]>();
    this.advanceFractures(timeAfterStep, contactTickets, partReplacements);
    if (capture) this.seatArrivals();
    this.thermal.convertContacts(contactTickets, partReplacements);
    this.thermal.collectParticles();
    this.thermal.step(elapsed);
    this.driven((entry, drive) => {
      if (drive.kind === "follow" && entry.matter.kind !== "elastic")
        for (const body of rigidPortions(entry.matter)) body.settle();
    });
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
    for (const run of this.departures)
      for (const [, entry] of run.supports())
        retireMatter(this.solver, entry.matter);
    this.departures = [];
    this.selection = "initial";
    this.destination = undefined;
    this.queued = undefined;
    this.milestones = [];
    for (const entry of this.entries.values()) {
      if (entry.status !== "unmeasured") {
        entry.grips.clear();
        retireMatter(this.solver, entry.matter);
      }
    }
    for (const shard of this.detachedShards) shard.piece.retire();
    this.entries.clear();
    this.detachedShards = [];
    this.joints.clear();
    this.thermal.sync(this.claims, []);
    this.remainder = 0;
    this.untilTick = tick;
  }

  private restoreRigid(key: K, sheet: Bounds, part: SavedRigid): Rigid {
    const rigid = new Rigid(this.solver, sheet, part);
    rigid.expose(this.solids, key, part.solid);
    return rigid;
  }

  private restoreIntactMatter(
    key: K,
    sheet: Bounds,
    properties: MaterialProperties,
    saved: IntactMatter<SavedRigid, SavedElastic>,
  ): IntactMatter {
    if (saved.kind === "elastic") {
      const strip = new Elastic(
        this.solver,
        sheet,
        properties.elastic!,
        saved.strip,
      );
      strip.expose(this.solids, key, saved.strip.solid);
      return { kind: "elastic", strip };
    }
    return {
      kind: "rigid",
      pieces: saved.pieces.map((p) => this.restoreRigid(key, sheet, p)),
    };
  }

  private restoreMatter(
    key: K,
    sheet: Bounds,
    properties: MaterialProperties,
    saved: Matter<SavedRigid, SavedElastic>,
  ): Matter {
    if (!openMatter(saved))
      return this.restoreIntactMatter(key, sheet, properties, saved);
    const arrivals = saved.arrivals.map(({ piece, attachment }) => ({
      piece: this.restoreRigid(key, sheet, piece),
      attachment,
    }));
    if (saved.kind === "assembly") return { ...saved, arrivals };
    return {
      ...saved,
      arrivals,
      remnants: saved.remnants.map((rem) => {
        const rigid = this.restoreRigid(key, saved.admittedSheet, rem.rigid);
        return rem.state === "propagating"
          ? { ...rem, rigid }
          : { state: "anchored", rigid };
      }),
    };
  }

  private reconnect(key: K, saved: SavedEntry<S>) {
    if (saved.status === "unmeasured") {
      this.entries.set(key, saved);
      return;
    }
    const gripsFor = (matter: Matter) => {
      const portions = matterPortions(matter);
      return this.makeGrips({
        grips: saved.grips,
        resolveHost: (partId) => portions.find((p) => p.partId === partId),
      });
    };
    if (saved.status === "retiring") {
      const matter = this.restoreIntactMatter(
        key,
        saved.sheet,
        saved.properties,
        saved.matter,
      );
      this.entries.set(key, { ...saved, grips: gripsFor(matter), matter });
      return;
    }
    const matter = this.restoreMatter(
      key,
      saved.sheet,
      saved.properties,
      saved.matter,
    );
    this.entries.set(key, { ...saved, grips: gripsFor(matter), matter });
  }

  private reconnectDetached(
    savedShards: ReadonlyArray<DetachedShard<K, S, SavedRigid>>,
  ) {
    for (const ss of savedShards) {
      this.detachedShards.push({
        ...ss,
        piece: this.restoreRigid(ss.key, ss.exposure.sheet, ss.piece),
      });
    }
  }

  private admitMatter(
    key: K,
    properties: MaterialProperties,
    sheet: S,
  ): Matter {
    if (this.selection === "departed")
      return { kind: "assembly", arrivals: [] };
    if (this.destination && !this.claims.instant.has(key)) {
      claimDelivery(this.claims, key);
      return {
        kind: "assembly",
        arrivals: [],
        pending: this.faces(sheet, properties),
      };
    }
    const { cuts, density, elastic } = properties;
    const supply = this.claims.gatherings.get(key);
    if (supply) return this.supply(key, sheet, properties, supply);
    const drive = this.claims.drives.get(key);
    const offset = this.claims.offsets.get(key);
    const solid = this.claims.solids.get(key);
    if (elastic && drive) elasticDrive(key, drive);
    const shapes = cut(sheet, cuts);
    let matter: IntactMatter;
    if (elastic) {
      const id = this.nextPartId++;
      const strip = new Elastic(this.solver, sheet, elastic, {
        partId: id,
        pieceId: id,
        shape: shapes[0]!,
        offset,
        density,
      });
      strip.expose(this.solids, key, solid);
      matter = { kind: "elastic", strip };
    } else {
      const pieces: Rigid[] = [];
      try {
        for (const shape of shapes) {
          const id = this.nextPartId++;
          const piece = new Rigid(this.solver, sheet, {
            partId: id,
            pieceId: id,
            shape,
            density,
            offset,
            body: initialBody(drive),
          });
          pieces.push(piece);
          piece.expose(this.solids, key, solid);
        }
        matter = { kind: "rigid", pieces };
      } catch (error) {
        for (const piece of pieces) piece.retire();
        throw error;
      }
    }
    // [LAW:one-source-of-truth] Apply initial drives on admission without
    // waking seated follow controls unless an initial offset displaced them.
    if (drive) {
      const displaced = Boolean(offset?.[0] || offset?.[1]);
      this.applyMatterDrive(
        key,
        matter,
        drive,
        drive.kind !== "follow" || displaced,
      );
    }
    return matter;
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

  private fittedSheet(sheet: S, previous?: S, now = this.acceptedTime) {
    return this.timeline?.fit(sheet, previous, now) ?? sheet;
  }

  // [LAW:one-source-of-truth] The saved material sets the geometry. The
  // live host supplies the current ink and stacking order. This is neither
  // a physical input nor a display turn, so leave unsampled time intact.
  reconcile({ members }: MaterialFit<K, S>) {
    // A fresh reading starts at the checkpoint. Its first display still
    // owes the solver any unsampled time preceding the checkpoint.
    const gap = this.date.at(this.hostMs) - this.processed;
    const instant = this.acceptedTime + this.admitTime(gap, "display");
    const catchingUp = instant > this.acceptedTime && this.moving;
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
        next.set(key, {
          ...entry,
          sheet: this.fittedSheet(member.sheet, entry.sheet, instant),
          earlier:
            (entry.properties.fracture || this.queued) && catchingUp
              ? { until: instant, sheet: entry.sheet, previous: entry.earlier }
              : undefined,
        });
      else throw new MotionError(`Checkpoint layout differs at ${key}`);
    }
    this.entries = next;
  }

  // [LAW:single-enforcer] Compute one refit plan per live entry so pre-fit
  // subtick splitting and physical refit execution agree on every condition.
  private planMemberRefit(key: K, prior: LiveEntry<S>, member: Member<S>) {
    const sheet = member.status === "fitted" ? member.sheet : prior.sheet;
    const delta = refit(prior.sheet, sheet);
    const statusChanged = prior.status !== member.status;
    const needsExposure =
      statusChanged &&
      (this.claims.solids.has(key) || openMatter(prior.matter));
    const needsGeometry =
      delta !== "ink" &&
      (hasMaterial(prior.matter) ||
        (prior.matter.kind === "assembly" && !!prior.matter.pending));
    return {
      sheet,
      delta,
      statusChanged,
      needsExposure,
      physical: prior.status === "retiring" || needsExposure || needsGeometry,
    };
  }

  private refitNeedsSubtickSplit(fit: MaterialFit<K, S>): boolean {
    for (const [key, prior] of this.entries)
      if (
        !fit.members.has(key) &&
        prior.status !== "unmeasured" &&
        prior.status !== "retiring" &&
        hasMaterial(prior.matter)
      )
        return true;
    for (const [key, member] of fit.members) {
      const prior = this.entries.get(key);
      if (!prior || prior.status === "unmeasured") {
        if (member.status === "fitted") return true;
      } else if (this.planMemberRefit(key, prior, member).physical) {
        return true;
      }
    }
    return false;
  }

  // [LAW:no-ambient-temporal-coupling] Step any pending sub-tick remainder
  // BEFORE inspecting live entries for physical refits so fractures advancing
  // inside that remainder never invalidate pre-built entry maps or closures;
  // pure ink-only refits never split a tick.
  fit(
    now: number,
    fit: MaterialFit<K, S> | Retired,
    admission = Symbol("admission"),
  ) {
    this.elapse(now);
    if (fit.kind !== "refit") {
      this.beforeChange();
      this.replaceLayout(fit.kind === "retired");
      if (fit.kind === "retired") {
        this.syncTopology();
        this.finishBoundary();
        return;
      }
    } else {
      if (this.selection === "initial") this.selection = "live";
      this.withdraw(now, (key) => fit.members.get(key)?.status === "fitted");
      if (this.refitNeedsSubtickSplit(fit)) this.beforeChange();
    }
    const next = new Map<K, Entry<S>>();
    const created: Array<AttachedEntry<S>> = [];
    const changes: Array<() => void> = [];
    const pending = this.exchanges.length;
    try {
      // [LAW:one-source-of-truth] Depth follows host order above coasting
      // material. Both the display and the step consume this one set.
      for (const [key, prior] of this.entries) {
        if (fit.members.has(key) || prior.status === "unmeasured") continue;
        if (prior.status === "retiring") {
          next.set(key, prior);
          continue;
        }
        if (openMatter(prior.matter)) {
          const fractured = prior.matter;
          if (fractured.kind === "assembly")
            changes.push(() => dropFaces(this.solver, fractured));
          if (fractured.arrivals.length)
            changes.push(() => this.releaseArrivals(key, prior, fractured));
          if (fractured.kind === "fractured" && fractured.remnants.length > 0) {
            changes.push(() => this.releaseRemnants(key, prior, fractured));
          }
          continue;
        }
        const portions = matterPortions(prior.matter);
        // [LAW:types-are-the-program] Layout membership ends here. Static
        // material leaves with its placement. Mobile material is released, as
        // if its drive ended first, and coasts in the world until reclaimed.
        if (!portions.some((p) => p.mobile)) {
          changes.push(() => {
            prior.grips.clear();
            retireMatter(this.solver, prior.matter);
          });
          continue;
        }
        const retiring: RetiringEntry<S> = {
          admission: prior.admission,
          properties: prior.properties,
          sheet:
            this.timeline?.freeze(prior.sheet, this.acceptedTime) ??
            prior.sheet,
          grips: prior.grips,
          matter: prior.matter,
          status: "retiring",
          from: prior.status,
          expires: this.processed + reclaim,
        };
        next.set(key, retiring);
        // [LAW:one-source-of-truth] Withdrawing layout membership releases any
        // active non-free drive so coasting material moves freely without
        // spuriously waking already-free or un-driven assemblies.
        const hadActiveDrive = !sameDrive(
          effectiveDrive(this.claims.drives.get(key), true),
          unconstrained,
        );
        changes.push(() => {
          retiring.grips.clear();
          for (const p of portions) p.expose(this.solids, key);
          if (hadActiveDrive)
            this.applyMatterDrive(key, retiring.matter, unconstrained);
        });
      }
      for (const [key, member] of fit.members) {
        const prior = this.entries.get(key);
        if (!prior || prior.status === "unmeasured") {
          if (member.status === "clipped") {
            next.set(key, { status: "unmeasured" });
          } else {
            const properties =
              this.claims.materials.get(key) ?? defaultMaterial;
            const added: AttachedEntry<S> = {
              admission,
              status: "fitted",
              sheet: this.fittedSheet(member.sheet),
              properties,
              grips: this.makeGrips(),
              matter: this.admitMatter(key, properties, member.sheet),
            };
            created.push(added);
            next.set(key, added);
          }
          continue;
        }
        const plan = this.planMemberRefit(key, prior, member);
        const updated: AttachedEntry<S> = {
          admission: prior.admission,
          status: member.status,
          sheet: this.fittedSheet(plan.sheet, prior.sheet),
          properties: prior.properties,
          grips: prior.grips,
          matter: prior.matter,
        };
        next.set(key, updated);
        if (!plan.physical) continue;
        changes.push(() => {
          const drive = this.claims.drives.get(key);
          const surface =
            member.status === "fitted"
              ? contactSurface(this.claims, key, prior.matter)
              : undefined;
          // [LAW:one-source-of-truth] Retiring already left material in the free
          // state; reinstall only when a non-free drive claims the reclaimed key.
          if (prior.status === "retiring" && drive && drive.kind !== "free")
            this.applyMatterDrive(key, updated.matter, drive);
          const { matter } = updated;
          if (matter.kind === "fractured") {
            if (plan.delta === "position") {
              for (const r of matter.remnants)
                r.rigid.retarget(
                  prior.sheet,
                  plan.sheet,
                  drive,
                  this.simulated,
                );
            } else if (plan.delta === "shape" && matter.remnants.length > 0) {
              const kept: Remnant[] = [];
              const lost: Rigid[] = [];
              for (const rem of matter.remnants) {
                if (!rem.rigid.rebindSheetFaces(plan.sheet)) {
                  lost.push(this.arrestRemnant(rem).rigid);
                } else {
                  rem.rigid.retarget(
                    prior.sheet,
                    plan.sheet,
                    drive,
                    this.simulated,
                  );
                  kept.push(rem);
                }
              }
              if (lost.length > 0) {
                matter.remnants = kept;
                this.releaseShards(key, prior, lost);
                this.refreshRemnantDrive(key, matter);
              }
            }
            if (plan.statusChanged) {
              for (const r of matter.remnants)
                r.rigid.expose(this.solids, key, surface);
            }
          }
          if (openMatter(matter)) {
            this.refitArrivals(key, matter, prior, plan.sheet, surface);
            if (
              matter.kind === "assembly" &&
              matter.pending &&
              plan.delta !== "ink"
            ) {
              dropFaces(this.solver, matter);
              matter.pending = this.faces(
                plan.sheet,
                prior.properties,
                matter.arrivals,
              );
            }
            updated.grips.reconcile(attachedPortions(matter));
            if (plan.statusChanged && member.status === "fitted")
              this.revealClippedShards(key, updated.admission, surface);
            return;
          }
          const shapes =
            plan.delta === "shape"
              ? cut(plan.sheet, prior.properties.cuts)
              : undefined;
          if (matter.kind === "elastic") {
            if (shapes) matter.strip.refit(shapes[0]!);
            if (shapes || plan.needsExposure)
              matter.strip.expose(this.solids, key, surface);
          } else {
            for (const [i, p] of matter.pieces.entries()) {
              if (shapes)
                this.exchange(key, p, plan.sheet, {
                  shape: shapes[i]!,
                  prior: prior.sheet,
                  drive,
                });
              else p.retarget(prior.sheet, plan.sheet, drive, this.simulated);
              if (shapes || plan.needsExposure)
                p.expose(this.solids, key, surface);
            }
          }
          updated.grips.reconcile(matterPortions(matter));
        });
      }
      for (const change of changes) change();
      this.entries = next;
      // [LAW:types-are-the-program] A valid refit can take the material from
      // under an installed point. That connection alone suspends, as an end
      // awaiting its fit does, and acts again once its support returns.
      this.syncTopology();
      this.finishBoundary();
    } catch (error) {
      for (const added of created) {
        added.grips.clear();
        retireMatter(this.solver, added.matter);
      }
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
    if (
      (entry?.status !== "fitted" && entry?.status !== "clipped") ||
      openMatter(entry.matter)
    )
      throw new MotionError(`No attached material named ${key}`);
    if (entry.matter.kind === "elastic")
      throw new MotionError("Mass transfer requires rigid material");
    const { pieces } = entry.matter;
    const { sheet } = entry;
    const total = totalMass(pieces);
    const removed = flow.remove?.mass ?? 0;
    if (removed !== "all" && removed >= total)
      throw new MotionError(
        `Removal must leave material on ${key} or replace it all`,
      );
    const remaining = removed === "all" ? 0 : total - removed;
    const mass = remaining + (flow.add?.mass ?? 0);
    this.change(now);
    if (removed === "all") entry.grips.clear();
    // [LAW:one-source-of-truth] Proportional transfer leaves each portion's
    // mass share invariant.
    for (const p of pieces) {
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
        p.partId,
        key,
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
    entry.grips.reconcile(pieces);
    if (removed === "all") this.entries.set(key, { ...entry, admission });
  }

  heat(now: number, key: K, input: HeatOptions) {
    const edit = admit(heatSchema, input, `${String(key)}.heat`);
    const hasAttached = () => {
      const e = this.entries.get(key);
      return (
        (e?.status === "fitted" || e?.status === "clipped") &&
        attachedPortions(e.matter).length > 0
      );
    };
    if (!hasAttached())
      throw new MotionError(`No attached material named ${String(key)}`);
    if (!this.claims.thermals.has(key))
      throw new MotionError(`No thermal material named ${String(key)}`);
    this.change(now);
    if (!hasAttached())
      throw new MotionError(`No attached material named ${String(key)}`);
    this.thermal.heat(key, edit);
  }

  deposit(
    now: number,
    population: Population,
    samples: readonly DepositSample[],
    options: DepositConfig,
  ) {
    const installed = this.claims.populations.get(population);
    if (!installed)
      throw new MotionError(
        "Deposit requires a population installed in this world",
      );
    if (
      !installed.properties.flight &&
      samples.some(
        (s) => s.velocity || s.angle !== undefined || s.spin !== undefined,
      )
    )
      throw new MotionError("Launch requires flight properties");
    this.change(now);
    this.thermal.deposit(population, samples, options);
  }

  // [LAW:one-source-of-truth] A broadcast carries one impulse per rule.
  // Sharing by mass keeps its effect independent of cuts and avoids
  // inventing a contact point in a gap between portions.
  push(now: number, keys: readonly K[], impulse: Impulse) {
    this.elapse(now);
    const dynamicPortions = (key: K) => {
      const entry = this.entries.get(key);
      const portions =
        entry?.status === "fitted" || entry?.status === "clipped"
          ? attachedPortions(entry.matter)
          : [];
      return portions[0]?.dynamic ? portions : undefined;
    };
    const skipped: K[] = [];
    let splitTick = false;
    for (const key of keys) {
      if (!dynamicPortions(key)) {
        skipped.push(key);
        continue;
      }
      if (!splitTick) {
        this.beforeChange();
        splitTick = true;
      }
      const livePortions = dynamicPortions(key);
      if (!livePortions) {
        skipped.push(key);
        continue;
      }
      const mass = totalMass(livePortions);
      for (const p of livePortions) p.push(impulse, mass);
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
    const body = attachedPortions(support.matter).findLast((p) => p.covers(uv));
    if (!body) throw new MotionError("The impulse missed the fitted material");
    return body;
  }

  kick(now: number, key: K, uv: ControlPoint, impulse: Impulse) {
    const body = this.hit(key, uv);
    if (!body.dynamic)
      throw new MotionError("An impulse requires moving material");
    this.change(now);
    const refreshed = this.hit(key, uv);
    refreshed.impulse(uv, impulse);
    const parent = this.tryInitiateRupture(
      key,
      this.simulated / unitsPerSecond,
      { uv, impulse },
    );
    if (parent) {
      this.syncTopology([parent]);
      this.finishBoundary();
    }
  }

  sample(now: number, mode: Advance = "display") {
    this.elapse(now, mode);
    const deformations: Array<Deformation<K>> = [];
    const pieces: Array<Piece<K>> = [];
    const materials: Array<MaterialSample<K, S>> = [];
    const members: Array<MemberState<K>> = [];
    const samplePortion = (
      portion: Portion,
      key: K,
      status: Piece<K>["status"],
    ) => {
      const fragment = portion.sample(key, status);
      const radiation = this.thermal.radiation(fragment.partId);
      return radiation ? { ...fragment, radiation } : fragment;
    };

    // Detached loose debris paints beneath current controls, just as retiring
    // material does, grouped into one draw layer per unique (key, sheet).
    const shardSamples = new Map<symbol, MaterialSample<K, S>>();
    for (const shard of this.detachedShards) {
      const frag = samplePortion(shard.piece, shard.key, "detached");
      pieces.push(frag.pose);
      if (shard.exposure.state !== "visible") continue;
      const layerId = this.shardLayerId(shard.key, shard.exposure.sheet);
      let group = shardSamples.get(layerId);
      if (!group) {
        group = {
          id: layerId,
          elevation: this.claims.elevations.get(shard.key) ?? 0,
          key: shard.key,
          sheet: shard.exposure.sheet,
          fragments: [],
        };
        shardSamples.set(layerId, group);
        materials.push(group);
      }
      group.fragments.push(frag);
    }

    for (const run of this.departures)
      for (const [key, entry] of run.supports()) {
        const fragments: Array<Fragment<K>> = [];
        for (const p of matterPortions(entry.matter)) {
          const f = samplePortion(p, key, "retiring");
          fragments.push(f);
          pieces.push(f.pose);
          if (f.surface) deformations.push(f.surface.deformation);
        }
        if (entry.status === "fitted" && fragments.length)
          materials.push({
            id: entry.admission,
            key,
            sheet: entry.sheet,
            elevation: this.claims.elevations.get(key) ?? 0,
            fragments,
          });
      }

    for (const [key, entry] of this.entries) {
      const { status } = entry;
      if (status === "unmeasured") {
        members.push({ key, status: "clipped", fractured: false });
        continue;
      }
      if (status !== "retiring")
        members.push({
          key,
          status,
          fractured: entry.matter.kind === "fractured",
        });
      const fragments: Array<Fragment<K>> = [];
      visitMaterial(entry, (p, state) => {
        const fragment = samplePortion(p, key, state);
        fragments.push(fragment);
        pieces.push(fragment.pose);
        if (fragment.surface) deformations.push(fragment.surface.deformation);
      });
      if (entry.matter.kind === "fractured" && entry.properties.elastic) {
        const propagating = entry.matter.remnants.filter(
          (r): r is PropagatingRemnant => r.state === "propagating",
        );
        const remDef = remnantDeformation(
          key,
          propagating,
          entry.properties.elastic.modulus * entry.properties.elastic.depth,
          entry.properties.elastic.maxStrain,
        );
        if (remDef) deformations.push(remDef);
      }
      const coverage = entry.status === "retiring" ? entry.from : entry.status;
      if (
        coverage === "fitted" &&
        (fragments.length > 0 || entry.matter.kind === "assembly")
      )
        materials.push({
          key,
          elevation: this.claims.elevations.get(key) ?? 0,
          lamps: status === "fitted" ? this.claims.lamps.get(key) : undefined,
          sheet: entry.sheet,
          legible:
            !this.destination ||
            entry.matter.kind !== "assembly" ||
            seated(entry.matter),
          fragments,
        });
    }
    const {
      exchanges,
      fractures,
      driveWork,
      captureWork,
      dampingLoss,
      elasticWork,
    } = this;
    const milestones = this.milestones;
    this.milestones = [];
    this.exchanges = [];
    this.fractures = [];
    this.elasticWork = this.driveWork = this.captureWork = this.dampingLoss = 0;
    return {
      materials,
      observation: {
        milestones,
        members,
        pieces,
        contacts: this.solids.contacts.take(),
        // [LAW:nothing-unseen] [LAW:no-ambient-temporal-coupling] Sample
        // sustained geometric surface contacts at the advanced simulation date.
        touches: this.claims.observeTouches ? this.solids.touches() : undefined,
        exchanges,
        fractures,
        deformations,
        elasticWork,
        driveWork,
        captureWork,
        dampingLoss,
        air: this.boundaries()?.sample(),
        ...this.thermal.takeParticles(),
        thermal: this.thermal.takeSummary(),
        simulatedSeconds: this.simulated / unitsPerSecond,
        omittedSeconds: this.omitted / unitsPerSecond,
      },
    };
  }

  dispose() {
    this.discard();
    this.exchanges = [];
    this.fractures = [];
    this.thermal.dispose();
    this.solids.dispose();
    this.solver.free();
  }
}
