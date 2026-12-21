import R from "@dimforge/rapier2d-compat";
import {
  pixelsPerMetre,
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
  type BodyState,
} from "./loads.js";
import type { Control, ControlContent } from "./inputs.js";
import { stepSeconds } from "./time.js";

// [LAW:no-shared-mutable-globals] exception: Rapier initializes the WASM
// bindings of its module once. The promise shares no bodies between views.
let initialized: Promise<void> | undefined;
export function initialize() {
  return (initialized ??= R.init());
}

const exitSeconds = 0.18;
export const metres = (pixels: Point) => scale(pixels, 1 / pixelsPerMetre);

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
  ) {
    const at = metres(slot.center);
    this.body = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(at.x, at.y)
        .setCanSleep(false)
        .setCcdEnabled(true),
    );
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
    const returning = this.presence === "exiting";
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

  follow() {
    return this.add({
      local: { x: 0, y: 0 },
      target: () => metres(this.slot.center),
      frequency: 2.1,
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

  apply(state: BodyState, dt: number) {
    if (!this.springs.size) return;
    const load = combinedLoad(state, this.springs);
    this.body.applyImpulse(scale(load.force, dt), true);
    this.body.applyTorqueImpulse(load.torque * dt, true);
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
  private still = 0;
  seconds = 0;

  constructor() {
    this.world.lengthUnit = 0.08;
  }

  private remove(control: Control, part: Part) {
    this.world.removeRigidBody(part.body);
    this.parts.delete(control);
  }

  fit(
    slots: ReadonlyMap<Control, Slot | undefined>,
    contents: ReadonlyMap<Control, ControlContent>,
  ) {
    let changed = false;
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
        this.parts.set(control, new Part(control, slot, content, this.world));
        changed = true;
      }
    }
    return changed;
  }

  wake() {
    this.still = 0;
  }

  step() {
    let count = 1;
    for (const p of this.parts.values())
      count = Math.max(count, subdivisions(p.state(), p.springs, stepSeconds));
    const dt = stepSeconds / count;
    this.world.timestep = dt;
    let quiet = true;
    for (let i = 0; i < count; i++) {
      const sites = Array.from(this.parts.values(), (p) => ({
        p,
        state: p.state(),
      }));
      for (const { p, state } of sites) p.apply(state, dt);
      this.world.step();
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
