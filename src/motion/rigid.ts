import R from "@dimforge/rapier2d-compat";
import {
  pixelsPerMetre,
  add,
  metres,
  scale,
  difference,
  geometryChange,
  type Box,
  type Slot,
  type Point,
} from "./geometry.js";
import {
  combinedLoad,
  restitution,
  subdivisions,
  type Spring,
  type Load,
  reduceLoads,
  noLoad,
  type BodyState,
} from "./loads.js";
import type { Control, ControlContent } from "./inputs.js";
import {
  tank,
  tankAxis,
  type Tank,
  type Capacity,
  type Fraction,
} from "./liquid.js";
import { Atmosphere } from "./air.js";
import { Constraints } from "./constraints.js";
import { stepSeconds } from "./time.js";
import { capture, type Collector } from "./sweep.js";

// [LAW:no-shared-mutable-globals] exception: Rapier initializes the WASM
// bindings of its module once. The promise shares no bodies between views.
let initialized: Promise<void> | undefined;
export function initialize() {
  return (initialized ??= R.init());
}

const exitSeconds = 0.18;
const restSpeed = 0.45 / pixelsPerMetre;

export class Part {
  readonly body: R.RigidBody;
  readonly springs = new Set<Spring>();
  private shapes: R.Collider[] = [];
  private boxes: Box[] = [];
  private solidCount = 0;
  draggable = 0;
  // [LAW:types-are-the-program] An exit always has a visible image and
  // time left. A hidden member keeps its body but has no such image.
  private placement: "visible" | "hidden" | { remaining: number } = "visible";

  get presence() {
    return typeof this.placement === "string"
      ? this.placement
      : ("exiting" as const);
  }

  get aperture() {
    return typeof this.placement === "string"
      ? 1
      : this.placement.remaining / exitSeconds;
  }

  leave() {
    if (this.placement === "hidden") return "retire";
    this.placement = { remaining: exitSeconds };
    return "exiting";
  }

  advanceExit() {
    if (typeof this.placement === "string") return "member";
    this.placement.remaining -= stepSeconds;
    return this.placement.remaining <= 0 ? "retire" : "exiting";
  }

  constructor(
    readonly control: Control,
    public slot: Slot,
    public content: ControlContent,
    private world: R.World,
    readonly joints: Constraints,
    readonly admission: number,
  ) {
    const at = metres(slot.center);
    this.body = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(at.x, at.y)
        .setCanSleep(false)
        .setCcdEnabled(true),
    );
    this.body.userData = this;
    this.shape();
  }

  // [LAW:one-source-of-truth] Never put a solid hull over an empty gap.
  // Refitting redistributes the original mass over the new fitted area.
  private shape() {
    const { spans, center } = this.slot;
    // [LAW:one-source-of-truth] Rapier and swept points see the same
    // disjoint rectangles in metres, relative to the body's centroid.
    this.boxes = spans.map((b) => ({
      ...metres(difference(b, center)),
      width: b.width / pixelsPerMetre,
      height: b.height / pixelsPerMetre,
    }));
    const total = this.boxes.reduce((sum, b) => sum + b.width * b.height, 0);
    for (const shape of this.shapes) this.world.removeCollider(shape, true);
    this.shapes = this.boxes.map((b) => {
      return this.world.createCollider(
        R.ColliderDesc.cuboid(b.width / 2, b.height / 2)
          .setTranslation(b.x + b.width / 2, b.y + b.height / 2)
          .setMass((this.control.mass * b.width * b.height) / total)
          .setRestitution(restitution)
          .setSensor(!this.contact),
        this.body,
      );
    });
    this.body.recomputeMassPropertiesFromColliders();
  }

  // [LAW:one-source-of-truth] Losing the fitted surface withdraws
  // contact, while mass, motion and relationships stay on this body.
  private get contact() {
    return this.placement === "visible" && this.solidCount > 0;
  }

  collector(before: BodyState): Collector | undefined {
    if (!this.contact) return;
    return {
      order: this.admission,
      boxes: this.boxes,
      before,
      after: this.state(),
      take: (local, speed, mass) => {
        const { impulse, point } = capture(this.state(), local, speed, mass);
        this.body.applyImpulseAtPoint(impulse, point, true);
        return impulse;
      },
    };
  }

  private updateContact() {
    for (const shape of this.shapes) shape.setSensor(!this.contact);
  }

  solid() {
    if (++this.solidCount === 1) this.updateContact();
    return () => {
      if (--this.solidCount === 0) this.updateContact();
    };
  }

  retarget(slot: Slot | undefined): boolean {
    // [LAW:composability] A nonsolid member can still expose a surface or a fan.
    const visibilityChanged = this.presence !== (slot ? "visible" : "hidden");
    const active = this.contact;
    this.placement = slot ? "visible" : "hidden";
    const surfaceChanged = active !== this.contact;
    if (surfaceChanged) this.updateContact();
    if (!slot) return visibilityChanged || surfaceChanged;
    const change = geometryChange(this.slot, slot);
    this.slot = slot;
    if (change === "shape") this.shape();
    return change !== "none" || visibilityChanged || surfaceChanged;
  }

  state(): BodyState {
    const b = this.body;
    return {
      center: b.translation(),
      velocity: b.linvel(),
      angle: b.rotation(),
      spin: b.angvel(),
      mass: b.mass(),
      inertia: b.principalInertia(),
    };
  }

  add(spring: Spring) {
    this.springs.add(spring);
    return () => {
      this.springs.delete(spring);
    };
  }

  follow(frequency: number) {
    return this.add({
      local: { x: 0, y: 0 },
      target: () => metres(this.slot.center),
      frequency,
      damping: 0.77,
      upright: true,
    });
  }
  hold(local: Point, target: () => Point) {
    return this.add({
      local,
      target,
      frequency: 10,
      damping: 0.88,
      upright: false,
    });
  }

  private contents?: Tank;

  get liquid() {
    return this.contents?.snapshot(this.body.rotation());
  }
  get surface(): Tank["surface"] {
    return this.contents?.surface;
  }

  // [LAW:single-enforcer] A drain, fill and complete detachment all use
  // the same center port. Keep dry colliders and return displaced flow
  // momentum once. A later push on this turn sees the new mass.
  private replace(next?: Tank) {
    const reaction =
      (this.surface?.momentum ?? 0) - (next?.surface?.momentum ?? 0);
    this.contents = next;
    this.body.setAdditionalMass(next?.mass ?? 0, true);
    this.body.recomputeMassPropertiesFromColliders();
    if (reaction !== 0)
      this.body.applyImpulse(
        scale(tankAxis(this.body.rotation()), reaction),
        true,
      );
  }

  carry(full: Capacity) {
    return (level: Fraction) => {
      if (this.contents?.fill === level) return false;
      this.replace(tank(full, level, this.liquid));
      return true;
    };
  }

  unload() {
    this.replace();
  }

  push(impulse: Point) {
    const surface = this.surface;
    this.body.applyImpulse(
      surface ? surface.push(this.state(), impulse) : impulse,
      true,
    );
  }

  react(dt: number, before: BodyState) {
    const surface = this.surface;
    if (!surface) return true;
    const { impulse, peak } = surface.advance(dt, before, this.state());
    // [LAW:carrying-cost] A resting liquid need not wake Rapier.
    if (impulse.x !== 0 || impulse.y !== 0)
      this.body.applyImpulse(impulse, true);
    return peak < restSpeed;
  }

  airLoad: Load = noLoad;

  apply(state: BodyState, dt: number, air: Load) {
    // [LAW:one-source-of-truth] The step's mean reports the same impulse
    // the body received, even when transport demanded shorter intervals.
    const weight = dt / stepSeconds;
    this.airLoad = {
      force: add(this.airLoad.force, scale(air.force, weight)),
      torque: this.airLoad.torque + air.torque * weight,
    };
    const load = reduceLoads([combinedLoad(state, this.springs), air]);
    if (load.force.x || load.force.y)
      this.body.applyImpulse(scale(load.force, dt), true);
    if (load.torque) this.body.applyTorqueImpulse(load.torque * dt, true);
  }

  normalImpulse: Point = { x: 0, y: 0 };
  normalTotal = 0;
  lastContact: number | undefined;

  // [LAW:one-source-of-truth] Only solved normal impulses count. Read a
  // pair once while the manifold lives and give each body its own sign.
  contacts(end: number) {
    if (!this.contact) return;
    for (const shape of this.shapes) {
      this.world.contactPairsWith(shape, (other) => {
        if (other.handle <= shape.handle) return;
        const peer = other.parent()?.userData;
        if (!(peer instanceof Part)) throw Error("Unowned contact surface");
        if (!peer.contact) return;
        this.world.contactPair(shape, other, (points, flipped) => {
          let amount = 0;
          for (let i = 0; i < points.numContacts(); i++)
            amount += points.contactImpulse(i);
          if (amount <= 0) return;
          const push = scale(points.normal(), flipped ? amount : -amount);
          this.normalImpulse = add(this.normalImpulse, push);
          peer.normalImpulse = difference(peer.normalImpulse, push);
          this.normalTotal += amount;
          peer.normalTotal += amount;
          this.lastContact = peer.lastContact = end;
        });
      });
    }
  }

  quiet(before: BodyState, dt: number) {
    const v = this.body.linvel(),
      spin = this.body.angvel();
    // Include the solver's reactions. A loaded support can be in equilibrium.
    return (
      Math.hypot(v.x, v.y) < restSpeed &&
      Math.abs(spin) < 0.003 &&
      Math.hypot(v.x - before.velocity.x, v.y - before.velocity.y) *
        pixelsPerMetre <
        6 * dt &&
      Math.abs(spin - before.spin) < 0.05 * dt
    );
  }
}

// [LAW:one-source-of-truth] A view owns one solver. Refit, impulses,
// contacts, spring forces and observation all use the same bodies.
export class Mechanics {
  readonly world = new R.World({ x: 0, y: 0 });
  readonly parts = new Map<Control, Part>();
  readonly joints = new Constraints(this.world);
  readonly air = new Atmosphere();
  private admission = 0;
  private still = 0;
  seconds = 0;

  constructor() {
    this.world.lengthUnit = 0.08;
    // [LAW:carrying-cost] A drive loaded against a supported stop
    // couples several joints. See test/browser/crosswind.ts at full width.
    // Three constraint passes keep residual speed below the rest threshold.
    this.world.numInternalPgsIterations = 3;
  }

  private remove(control: Control, part: Part) {
    this.world.removeRigidBody(part.body);
    this.parts.delete(control);
  }

  fit(
    slots: ReadonlyMap<Control, Slot | undefined>,
    contents: ReadonlyMap<Control, ControlContent>,
    extent: Point,
  ) {
    let changed = this.air.resize(extent);
    for (const [control, part] of this.parts) {
      if (slots.has(control) || part.presence === "exiting") continue;
      // Only a visible image needs an exit. Neither case retains its
      // bindings. A returning image reclaims its previous body.
      if (part.leave() === "retire") this.remove(control, part);
      changed = true;
    }
    // Active entries follow paint order. Exits keep their old content
    // underneath the active controls for the rest of their lifetime.
    for (const [control, content] of contents) {
      const slot = slots.get(control);
      const existing = this.parts.get(control);
      if (existing) {
        changed = existing.retarget(slot) || changed;
        existing.content = content;
        this.parts.delete(control);
        this.parts.set(control, existing);
      } else if (slot) {
        this.parts.set(
          control,
          new Part(
            control,
            slot,
            content,
            this.world,
            this.joints,
            this.admission++,
          ),
        );
        changed = true;
      }
    }
    return changed;
  }

  wake() {
    this.still = 0;
  }

  step() {
    this.joints.begin();
    for (const p of this.parts.values()) p.airLoad = noLoad;
    let remaining = stepSeconds;
    let quiet = true;
    while (remaining > 0) {
      // [LAW:one-source-of-truth] Reassess the shared interval after a
      // collision. Every solver reads these velocities before any change.
      const sites = Array.from(this.parts.values(), (p) => ({
        p,
        state: p.state(),
        springs: p.springs,
      }));
      const exchange = this.air.prepare(sites);
      // [LAW:one-source-of-truth] Independent wave travel limits share
      // one interval. Both media advance once over that same duration.
      let rate = exchange.rate;
      for (const { p } of sites) rate = Math.max(rate, p.surface?.rate ?? 0);
      const dt = remaining / subdivisions(sites, remaining, rate);
      remaining -= dt;
      this.world.timestep = dt;
      if (this.joints.advance(dt)) quiet = false;
      for (const { p, state } of sites)
        p.apply(state, dt, exchange.load(p.control));
      this.world.step();
      // [LAW:one-source-of-truth] Flight uses the solved motion of every
      // solid, including supports and contacts. Only a populated field
      // needs the second set of poses.
      const calm = this.air.advance(dt, () => {
        const solids: Collector[] = [];
        for (const { p, state } of sites) {
          const surface = p.collector(state);
          if (surface) solids.push(surface);
        }
        return solids.sort((a, b) => a.order - b.order);
      });
      if (!calm) quiet = false;
      // [LAW:no-ambient-temporal-coupling] Read the solved wall after
      // contacts AND collection, then return one reaction for this interval.
      for (const { p, state } of sites) if (!p.react(dt, state)) quiet = false;
      for (const { p } of sites) p.contacts(this.seconds + stepSeconds);
      for (const { p, state } of sites) if (!p.quiet(state, dt)) quiet = false;
    }
    this.seconds += stepSeconds;
    for (const [control, p] of this.parts) {
      const state = p.advanceExit();
      if (state === "retire") this.remove(control, p);
      else if (state === "exiting") quiet = false;
    }
    this.still = quiet ? this.still + stepSeconds : 0;
    return this.still < 0.12;
  }

  dispose() {
    this.parts.clear();
    this.world.free();
  }
}
