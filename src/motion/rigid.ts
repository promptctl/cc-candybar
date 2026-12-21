import R from "@dimforge/rapier2d-compat";
import {
  pixelsPerMetre,
  add,
  metres,
  scale,
  difference,
  geometryChange,
  type Slot,
  type Point,
} from "./geometry.js";
import {
  combinedLoad,
  subdivisions,
  type Spring,
  type Load,
  reduceLoads,
  type BodyState,
} from "./loads.js";
import type { Control, ControlContent } from "./inputs.js";
import { Atmosphere } from "./air.js";
import { Constraints } from "./constraints.js";
import { stepSeconds } from "./time.js";

// [LAW:no-shared-mutable-globals] exception: Rapier initializes the WASM
// bindings of its module once. The promise shares no bodies between views.
let initialized: Promise<void> | undefined;
export function initialize() {
  return (initialized ??= R.init());
}

const exitSeconds = 0.18;

export class Part {
  readonly body: R.RigidBody;
  readonly springs = new Set<Spring>();
  private shapes: R.Collider[] = [];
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
    const total = spans.reduce((sum, b) => sum + b.width * b.height, 0);
    for (const shape of this.shapes) this.world.removeCollider(shape, true);
    this.shapes = spans.map((b) => {
      const offset = metres(
        difference({ x: b.x + b.width / 2, y: b.y + b.height / 2 }, center),
      );
      return this.world.createCollider(
        R.ColliderDesc.cuboid(
          b.width / (2 * pixelsPerMetre),
          b.height / (2 * pixelsPerMetre),
        )
          .setTranslation(offset.x, offset.y)
          .setMass((this.control.mass * b.width * b.height) / total)
          .setRestitution(0.28)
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
    const returning = this.presence !== (slot ? "visible" : "hidden");
    const active = this.contact;
    this.placement = slot ? "visible" : "hidden";
    const surfaceChanged = active !== this.contact;
    if (surfaceChanged) this.updateContact();
    if (!slot) return returning || surfaceChanged;
    const change = geometryChange(this.slot, slot);
    this.slot = slot;
    if (change === "shape") this.shape();
    return change !== "none" || returning || surfaceChanged;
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

  airLoad: Load | undefined;
  apply(state: BodyState, dt: number, air: Load | undefined) {
    this.airLoad = air;
    if (!this.springs.size && !air) return;
    const spring = combinedLoad(state, this.springs);
    const load = air ? reduceLoads([spring, air]) : spring;
    this.body.applyImpulse(scale(load.force, dt), true);
    this.body.applyTorqueImpulse(load.torque * dt, true);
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
      Math.hypot(v.x, v.y) * pixelsPerMetre < 0.45 &&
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
    extent?: Point,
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
    let remaining = stepSeconds;
    let quiet = true;
    while (remaining > 0) {
      // [LAW:one-source-of-truth] Reassess the shared interval after a
      // collision. Every solver reads these velocities before any change.
      const sites = Array.from(this.parts.values(), (p) => ({
        p,
        state: p.state(),
      }));
      const exchange = this.air.prepare(sites);
      const rate = exchange?.rate ?? 0;
      let count = Math.max(1, Math.ceil(remaining * rate));
      for (const { p, state } of sites)
        count = Math.max(
          count,
          subdivisions(state, p.springs, remaining, rate),
        );
      if (!Number.isFinite(count)) throw Error("Invalid coupled step rate");
      const dt = remaining / count;
      remaining -= dt;
      this.world.timestep = dt;
      if (this.joints.advance(dt)) quiet = false;
      if (!this.air.advance(dt)) quiet = false;
      for (const { p, state } of sites)
        p.apply(state, dt, exchange?.bodies.get(p.control));
      this.world.step();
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
