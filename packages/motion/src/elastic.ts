import type { RigidBody, SoftBody, World } from "@dimforge/rapier2d-compat";
import {
  MotionError,
  type Deformation,
  type Piece,
  type Vec,
} from "./contract.js";
import type { Fragment, Tie } from "./dynamics.js";
import { contains, pixelsPerMetre, type Bounds, type Cut } from "./geometry.js";
import { Grips, type SavedGrip } from "./grip.js";
import { admitStrip, checkStrip, Lattice, stiffness } from "./lattice.js";
import type { Drive } from "./rules.js";
import type { SavedSolid, Solid, Solids } from "./solids.js";
import type { Elasticity, Impulse, Surface } from "./values.js";

export interface SavedElastic {
  readonly soft: number;
  readonly size: Vec;
  readonly shape: Cut;
  readonly solid: SavedSolid | undefined;
  readonly grips: readonly SavedGrip[] | undefined;
}

export function checkDrive(drive: Drive | undefined) {
  if (drive?.kind === "hold" || drive?.kind === "follow")
    throw new MotionError(
      "Move an elastic support by welding it to a driven control",
    );
}

// [LAW:decomposition] A whole strip is one piece of material. Its mass,
// mesh, attachments and moving particles belong to the native world.
export class Elastic {
  readonly soft: SoftBody;
  readonly grips: Grips;
  readonly links = new Set<Tie>();
  readonly dynamic = true;
  readonly mobile = true;
  readonly held = true;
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
          drive: Drive | undefined;
          density: number;
        },
  ) {
    this.shape = initial.shape;
    this.limit = law.maxStrain;
    const saved = "soft" in initial;
    if (saved) {
      this.soft = solver.getSoftBody(initial.soft);
    } else {
      checkDrive(initial.drive);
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
      (uv) => this.frame(uv).body,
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
    for (const link of this.links) link.detach();
    this.solid?.remove();
    this.solver.removeSoftBody(this.soft);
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
      surface &&
      solids.add(
        key,
        this.soft.rootBody(),
        this.shape,
        bounds,
        this,
        surface,
        this.soft,
      );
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

  driveWith() {
    this.soft.resetForces(false);
    this.wake();
  }

  drive({ x, y }: Extract<Drive, { kind: "drive" }>) {
    this.soft.resetForces(false);
    // [LAW:one-source-of-truth] Rapier 0.21 adds the given force to
    // each particle. A drive supplies one total force to the strip.
    const count = this.soft.numParticles();
    this.soft.addForce({ x: x / count, y: y / count }, false);
    const start = this.soft.centerOfMass();
    return () => {
      const end = this.soft.centerOfMass();
      return x * (end.x - start.x) + y * (end.y - start.y);
    };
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

export function dragPower(solver: World) {
  let watts = 0;
  solver.forEachSoftBody((soft) => {
    if (!soft.isSleeping() && soft.linearDamping())
      watts +=
        2 *
        soft.linearDamping() *
        kinetic(soft.mass(), soft.particleVelocities());
  });
  return watts;
}
