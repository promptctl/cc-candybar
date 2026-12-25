import type { RigidBody, SoftBody, World } from "@dimforge/rapier2d-compat";
import { type Deformation, type Piece, type Vec } from "./contract.js";
import {
  contains,
  pixelsPerMetre,
  type Bounds,
  type Cut,
  type Fragment,
} from "./geometry.js";
import { Grips, type SavedGrip } from "./grip.js";
import { wakeJoined } from "./joints.js";
import { admitStrip, checkStrip, Lattice, stiffness } from "./lattice.js";
import { driveStep } from "./matter.js";
import type { ElasticDrive } from "./rules.js";
import type { SavedSolid, Solid, Solids } from "./solids.js";
import type { ContactSurface, Elasticity, Impulse } from "./values.js";

export interface SavedElastic {
  readonly soft: number;
  readonly size: Vec;
  readonly shape: Cut;
  readonly solid: SavedSolid | undefined;
  readonly grips: readonly SavedGrip[] | undefined;
}

// [LAW:decomposition] A whole strip is one piece of material. Its mass,
// mesh, attachments and moving particles belong to the native world.
export class Elastic {
  readonly soft: SoftBody;
  readonly grips: Grips;
  readonly dynamic = true;
  readonly mobile = true;
  readonly mass: number;
  private solid?: Solid;
  private readonly lattice: Lattice;
  private shape: Cut;
  private readonly limit: number;

  constructor(
    private readonly solver: World,
    origin: RigidBody,
    sheet: Bounds,
    law: Elasticity,
    initial:
      | SavedElastic
      | {
          shape: Cut;
          offset: Vec | undefined;
          density: number;
        },
  ) {
    this.shape = initial.shape;
    this.limit = law.maxStrain;
    const saved = "soft" in initial;
    if (saved) {
      this.soft = solver.getSoftBody(initial.soft);
    } else {
      checkStrip(initial.shape);
      this.soft = admitStrip(
        solver,
        sheet,
        initial.density,
        law,
        initial.offset ?? [0, 0],
      );
    }
    this.mass = this.soft.mass();
    this.lattice = new Lattice(
      this.soft,
      saved
        ? initial.size
        : [sheet.sizePx[0] / pixelsPerMetre, sheet.sizePx[1] / pixelsPerMetre],
    );
    this.grips = new Grips(
      solver,
      (uv) => this.frame(uv),
      origin,
      () => this.wake(),
      saved ? initial.grips : undefined,
    );
    if (!saved) this.soft.meshCollider(0)!.setCollisionGroups(0);
  }

  capture(): SavedElastic {
    return {
      soft: this.soft.handle,
      size: this.lattice.size,
      shape: this.shape,
      solid: this.solid?.capture(),
      grips: this.grips.capture(),
    };
  }

  retire() {
    this.grips.clear();
    wakeJoined(this.solver, this.soft, this.solid);
    this.solid?.remove();
    this.solver.removeSoftBody(this.soft);
  }

  expose<K>(solids: Solids<K>, key: K, surface?: ContactSurface | SavedSolid) {
    this.solid = solids.expose(
      this.solid,
      key,
      this.soft.rootBody(),
      this.soft,
      this.shape.interval,
      this,
      surface,
    );
  }

  // [LAW:one-source-of-truth] Physical area belongs to the admitted Lattice
  // mesh, independent of ink-only label refits on this.shape.
  get physicalArea(): number {
    return this.lattice.size[0] * this.lattice.size[1];
  }

  dragPower(): number {
    const damping = this.soft.linearDamping();
    if (this.soft.isSleeping() || !damping) return 0;
    return 2 * damping * kinetic(this.mass, this.soft.particleVelocities());
  }

  get radius() {
    return Math.hypot(...this.lattice.size) / 2;
  }
  get interval() {
    return this.shape.interval;
  }
  covers(uv: Vec) {
    return contains(this.shape.uv, uv);
  }
  frame(uv: Vec) {
    return this.lattice.frame(uv);
  }

  // The rest shape belongs to the admitted matter. A label resize
  // reprojects ink. Only the moving attachments pull on the strip.
  refit(shape: Cut) {
    checkStrip(shape);
    this.shape = shape;
  }

  retune(law: Elasticity) {
    const next = stiffness(law);
    return () => {
      const material = this.soft.material();
      const delta = next - material.youngModulus;
      const { integral } = this.lattice.strain(this.soft.particlePositions());
      material.youngModulus = next;
      this.soft.setMaterial(material);
      this.wake();
      return delta * integral;
    };
  }

  get moving() {
    return !this.soft.isSleeping();
  }
  wake() {
    this.solver.wakeUpSoftBody(this.soft, true);
  }

  // [LAW:one-source-of-truth] Rapier 0.21 adds the given force to each
  // particle and retains it across steps and snapshot restores.
  driveWith(drive: ElasticDrive, wake = true) {
    this.soft.resetForces(false);
    if (drive.kind === "drive") {
      const count = this.soft.numParticles();
      this.soft.addForce({ x: drive.x / count, y: drive.y / count }, false);
    }
    if (wake) wakeJoined(this.solver, this.soft, this.solid);
  }

  // [LAW:one-source-of-truth] Derive the float32-quantized total force Rapier
  // integrates on the particles directly from the portion's mass-scaled drive.
  drive({ x, y }: { readonly x: number; readonly y: number }) {
    const count = this.soft.numParticles();
    return driveStep(
      { x: Math.fround(x / count) * count, y: Math.fround(y / count) * count },
      () => this.soft.centerOfMass(),
      () => this.wake(),
    );
  }

  push([x, y]: Impulse) {
    // The bulk API takes impulse per unit mass (a uniform Δv).
    this.soft.applyImpulse({ x: x / this.mass, y: y / this.mass }, false);
    this.wake();
  }

  impulse(uv: Vec, push: Impulse) {
    this.lattice.strike(uv, push);
    this.wake();
  }

  sample<K>(key: K, status: Piece<K>["status"]): Fragment<K> {
    const p = this.soft.particlePositions(),
      v = this.soft.particleVelocities();
    const { strain, integral } = this.lattice.strain(p);
    const deformation: Deformation<K> = {
      key,
      strain,
      energy: integral * this.soft.material().youngModulus,
      withinLimit: strain <= this.limit,
      kineticEnergy: kinetic(this.mass, v),
    };
    const body = this.soft.rootBody(),
      centre = this.soft.centerOfMass();
    // A direct impulse has changed the particles before the next
    // solve refreshes the frame proxy. Read their actual momenta.
    let square = 0,
      x = 0,
      y = 0,
      moment = 0;
    for (let i = 0; i < p.length; i += 2) {
      const dx = p[i]! - centre.x,
        dy = p[i + 1]! - centre.y;
      x += v[i]!;
      y += v[i + 1]!;
      square += dx * dx + dy * dy;
      moment += dx * v[i + 1]! - dy * v[i]!;
    }
    return {
      cut: this.lattice.cut,
      pivotPx: [0, 0],
      surface: {
        worldPx: this.lattice.surface(p),
        original: this.shape,
        deformation,
      },
      pose: {
        key,
        status,
        interval: [...this.interval],
        size: [...this.lattice.size],
        centre: [centre.x, centre.y],
        velocity: [(2 * x) / v.length, (2 * y) / v.length],
        angle: body.rotation(),
        spin: square ? moment / square : 0,
        mass: this.mass,
        inertia: (square * this.mass * 2) / p.length,
      },
    };
  }
}

// [LAW:one-source-of-truth] Equal particle masses. The root proxy
// represents a frame, so its kinetic energy would miss internal motion.
function kinetic(mass: number, velocities: Float32Array) {
  let sum = 0;
  for (const speed of velocities) sum += speed * speed;
  return (mass * sum) / velocities.length;
}
