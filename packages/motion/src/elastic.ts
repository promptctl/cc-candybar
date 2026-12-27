import type { SoftBody, World } from "@dimforge/rapier2d-compat";
import {
  MotionError,
  type Deformation,
  type Piece,
  type Transport,
  type Vec,
} from "./contract.js";
import {
  clipToTriangle,
  contains,
  cutArea,
  pixelsPerMetre,
  polygonSignedArea,
  type Bounds,
  type Cut,
  type Fragment,
} from "./geometry.js";
import { wakeJoined, type ResolvedEndpoint } from "./joints.js";
import {
  admitStrip,
  checkStrip,
  Lattice,
  stiffness,
  twiceUvArea,
} from "./lattice.js";
import { driveStep } from "./matter.js";
import { FractureGeometry } from "./fracture.js";
import type { ElasticDrive } from "./rules.js";
import type { SavedSolid, Solid, Solids } from "./solids.js";
import type { ContactSurface, Elasticity, Impulse } from "./values.js";

export interface SavedElastic {
  readonly fractureGeometry: FractureGeometry;
  readonly partId: number;
  readonly pieceId: number;
  readonly soft: number;
  readonly size: Vec;
  readonly admittedSheet: Bounds;
  readonly admittedShape: Cut;
  readonly faces: readonly number[];
  readonly solid: SavedSolid | undefined;
}

export interface ElasticKinematicsSummary {
  readonly mass: number;
  readonly centre: Vec;
  readonly momentum: Vec;
  readonly velocity: Vec;
  readonly angularMomentumCm: number;
  readonly polarInertia: number;
  readonly spin: number;
  readonly totalKineticEnergy: number;
  readonly rigidKineticEnergy: number;
  readonly internalKineticEnergy: number;
}

const reboundLatticeCut = Symbol("reboundLatticeCut");
type StampedLatticeCut = Cut & { readonly [reboundLatticeCut]: true };

function stampLatticeCut(
  latticeCut: Cut,
  faces: readonly number[],
): StampedLatticeCut {
  return { ...latticeCut, faces, [reboundLatticeCut]: true };
}

// [LAW:parse-dont-validate] [LAW:one-source-of-truth] Stamp the admitted
// Lattice triangulation with integer sheet face indices from a candidate refit
// Cut once their 2D UV symmetric-difference area vanishes, eliminating dual-Cut
// rendering and runtime 2D point-in-triangle lookups during pointer hits.
function rebindLatticeCut(
  latticeCut: Cut,
  admittedShape: Cut,
  candidate: Cut,
): StampedLatticeCut {
  if (candidate === admittedShape)
    return stampLatticeCut(latticeCut, latticeCut.faces);
  const admittedArea = 0.5 * twiceUvArea(admittedShape.uv);
  const candidateArea = 0.5 * twiceUvArea(candidate.uv);
  let sharedArea = 0;
  for (const triA of admittedShape.uv) {
    for (const triB of candidate.uv) {
      const overlap = clipToTriangle(triA, triB);
      if (overlap.length >= 3) sharedArea += polygonSignedArea(overlap);
    }
  }
  if (admittedArea + candidateArea - 2 * sharedArea > 1e-6)
    throw new MotionError(
      "Elastic refit cannot cut or reshape admitted material",
    );

  const faces = latticeCut.uv.map((cellTri) => {
    let bestIdx = -1;
    let bestOverlap = 0;
    for (let k = 0; k < candidate.uv.length; k++) {
      const overlap = clipToTriangle(cellTri, candidate.uv[k]!);
      const area = overlap.length >= 3 ? polygonSignedArea(overlap) : 0;
      if (area > bestOverlap) {
        bestOverlap = area;
        bestIdx = k;
      }
    }
    if (bestIdx < 0)
      throw new MotionError(
        "Elastic refit cannot cut or reshape admitted material",
      );
    return candidate.faces[bestIdx] ?? bestIdx;
  });
  return stampLatticeCut(latticeCut, faces);
}

// [LAW:decomposition] A whole strip is one piece of material. Its mass,
// mesh, attachments and moving particles belong to the native world.
export class Elastic {
  readonly fractureGeometry: FractureGeometry;
  readonly partId: number;
  readonly pieceId: number;
  readonly soft: SoftBody;
  readonly dynamic = true;
  readonly mobile = true;
  readonly mass: number;
  readonly admittedSheet: Bounds;
  readonly admittedShape: Cut;
  readonly depth: number;
  private solid?: Solid;
  private resultant?: { x: number; y: number };
  readonly lattice: Lattice;
  private renderCut: StampedLatticeCut;
  private readonly limit: number;
  readonly area: number;

  constructor(
    private readonly solver: World,
    sheet: Bounds,
    law: Elasticity,
    initial:
      | SavedElastic
      | {
          partId: number;
          pieceId: number;
          shape: Cut;
          offset: Vec | undefined;
          density: number;
        },
  ) {
    this.partId = initial.partId;
    this.pieceId = initial.pieceId;
    const saved = "soft" in initial;
    this.admittedSheet = saved
      ? initial.admittedSheet
      : {
          originPx: [...sheet.originPx],
          sizePx: [...sheet.sizePx],
          ...(sheet.extent ? { extent: [...sheet.extent] } : {}),
          triangles: sheet.triangles,
        };
    this.admittedShape = saved ? initial.admittedShape : initial.shape;
    this.fractureGeometry = saved
      ? initial.fractureGeometry
      : new FractureGeometry(this.admittedShape, this.admittedSheet);
    this.limit = law.maxStrain;
    this.depth = law.depth;
    if (saved) {
      this.soft = solver.getSoftBody(initial.soft);
    } else {
      checkStrip(initial.shape);
      this.soft = admitStrip(
        solver,
        sheet,
        initial.shape,
        initial.density,
        law,
        initial.offset ?? [0, 0],
      );
    }
    const meshSize: Vec = saved
      ? initial.size
      : [sheet.sizePx[0] / pixelsPerMetre, sheet.sizePx[1] / pixelsPerMetre];
    this.lattice = new Lattice(this.soft, meshSize, this.admittedShape);
    this.renderCut = saved
      ? stampLatticeCut(this.lattice.cut, initial.faces)
      : rebindLatticeCut(this.lattice.cut, this.admittedShape, initial.shape);
    this.mass = this.soft.mass();
    // [LAW:one-source-of-truth] Physical area belongs to the admitted Lattice
    // mesh, independent of ink-only label refits.
    this.area = cutArea(this.admittedShape);
    if (!saved) this.soft.meshCollider(0)!.setCollisionGroups(0);
  }

  capture(): SavedElastic {
    return {
      fractureGeometry: this.fractureGeometry,
      partId: this.partId,
      pieceId: this.pieceId,
      soft: this.soft.handle,
      size: this.lattice.size,
      admittedSheet: this.admittedSheet,
      admittedShape: this.admittedShape,
      faces: this.renderCut.faces,
      solid: this.solid?.capture(),
    };
  }

  retire() {
    wakeJoined(this.solver, this.soft, this.solid);
    this.solid?.remove();
    this.solver.removeSoftBody(this.soft);
  }

  expose<K>(solids: Solids<K>, key: K, surface?: ContactSurface | SavedSolid) {
    this.solid = solids.expose(
      this.solid,
      this.partId,
      key,
      { kind: "soft", soft: this.soft },
      this.lattice.cut.interval,
      this,
      surface,
    );
  }

  clampParticles(u: number): number[] {
    return this.lattice.clampParticles(u);
  }

  private particleKineticEnergy(
    velocities = this.soft.particleVelocities(),
  ): number {
    const masses = this.lattice.particleMasses;
    const total = this.lattice.totalMass;
    if (!(total > 0)) return 0;
    let ke = 0;
    for (let i = 0; i < masses.length; i++) {
      const vx = velocities[2 * i]!,
        vy = velocities[2 * i + 1]!;
      ke += 0.5 * masses[i]! * (vx * vx + vy * vy);
    }
    return ke * (this.mass / total);
  }

  dragPower(): number {
    const damping = this.soft.linearDamping();
    return this.soft.isSleeping() || !damping
      ? 0
      : 2 * damping * this.particleKineticEnergy();
  }

  get interval() {
    return this.lattice.cut.interval;
  }
  // [LAW:one-source-of-truth] Query the same Lattice UV triangulation that
  // Lattice.strike and Drawing render so covers() and strike() never diverge.
  covers(uv: Vec) {
    return contains(this.lattice.cut.uv, uv);
  }
  frame(uv: Vec) {
    return this.lattice.frame(uv);
  }

  endpoint(uv: Vec): ResolvedEndpoint {
    return {
      kind: "elastic",
      partId: this.partId,
      soft: this.soft,
      clampParticles: this.lattice.clampParticles(uv[0]),
      ...this.lattice.frame(uv),
    };
  }

  // The rest shape belongs to the admitted matter. A label resize
  // reprojects ink. Only the moving attachments pull on the strip.
  refit(shape: Cut) {
    checkStrip(shape);
    this.renderCut = rebindLatticeCut(
      this.lattice.cut,
      this.admittedShape,
      shape,
    );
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

  // The centre can cross first while one end is still in the world.
  below(bottom: number) {
    return this.soft.computeParticleAabb().mins.y > bottom;
  }

  wake() {
    this.solver.wakeUpSoftBody(this.soft, true);
  }

  // [LAW:dataflow-not-control-flow] Weight per-particle forces uniformly by
  // Lattice.particleMasses across both grid and custom polygon meshes.
  driveWith(drive: ElasticDrive, wake = true) {
    this.soft.resetForces(false);
    this.resultant = undefined;
    if (drive.kind === "drive") {
      const masses = this.lattice.particleMasses;
      const total = this.lattice.totalMass;
      for (let i = 0; i < masses.length; i++) {
        const share = masses[i]! / total;
        this.soft.addParticleForce(
          i,
          { x: drive.x * share, y: drive.y * share },
          false,
        );
      }
    }
    if (wake) wakeJoined(this.solver, this.soft, this.solid);
  }

  // [LAW:one-source-of-truth] Rapier retains particle forces between steps.
  // Sum its accepted values once per load, including after snapshot restore.
  private sumForces() {
    const forces = this.soft.particleForces();
    let x = 0,
      y = 0;
    for (let i = 0; i < forces.length; i += 2) {
      x += forces[i]!;
      y += forces[i + 1]!;
    }
    return { x, y };
  }

  drive() {
    this.resultant ??= this.sumForces();
    return driveStep(
      this.resultant,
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

  // [LAW:one-source-of-truth] Orthogonal König decomposition of particle
  // kinematics into rigid CoM translation + spin and frame-indifferent
  // internal deformation energy.
  private kinematics(
    p: Float32Array,
    v: Float32Array,
  ): ElasticKinematicsSummary {
    const { particleMasses: masses, totalMass: totalM } = this.lattice;
    const { x: comX, y: comY } = this.soft.centerOfMass();
    let px = 0,
      py = 0,
      polarInertia = 0,
      angMomCm = 0;
    for (let i = 0; i < masses.length; i++) {
      const m = masses[i]!;
      const dx = p[2 * i]! - comX,
        dy = p[2 * i + 1]! - comY;
      const vx = v[2 * i]!,
        vy = v[2 * i + 1]!;
      px += m * vx;
      py += m * vy;
      polarInertia += m * (dx * dx + dy * dy);
      angMomCm += m * (dx * vy - dy * vx);
    }
    const spin = polarInertia > 0 ? angMomCm / polarInertia : 0;
    const transKe = (px * px + py * py) / (2 * totalM);
    const rotKe =
      polarInertia > 0 ? (angMomCm * angMomCm) / (2 * polarInertia) : 0;
    // [LAW:one-source-of-truth] Normalize float32-summed particle moments once
    // to this.mass so every consumer receives dimensionally consistent Joules,
    // momentum, and inertia without reaching into lattice.totalMass.
    const scale = totalM > 0 ? this.mass / totalM : 1;
    const totalKineticEnergy = this.particleKineticEnergy(v);
    const rigidKineticEnergy = (transKe + rotKe) * scale;
    const velocity: Vec = [px / totalM, py / totalM];
    return {
      mass: this.mass,
      centre: [comX, comY],
      momentum: [this.mass * velocity[0], this.mass * velocity[1]],
      velocity,
      angularMomentumCm: angMomCm * scale,
      polarInertia: polarInertia * scale,
      spin,
      totalKineticEnergy,
      rigidKineticEnergy,
      internalKineticEnergy: Math.max(
        0,
        totalKineticEnergy - rigidKineticEnergy,
      ),
    };
  }

  // [LAW:one-source-of-truth] Every child inherits the same parent state.
  // Read the particle arrays once per split, regardless of the number of pieces.
  fractureState() {
    const p = this.soft.particlePositions(),
      v = this.soft.particleVelocities();
    const kin = this.kinematics(p, v);
    return {
      kin,
      cells: this.lattice.inspectCells(
        p,
        this.soft.material().youngModulus,
        this.depth,
      ),
      at: (index: number, uv: Vec) =>
        this.lattice.kinematicsAt(index, uv, p, v, kin.spin),
    };
  }

  private measure() {
    const p = this.soft.particlePositions();
    const { strain, integral } = this.lattice.strain(p);
    const kin = this.kinematics(p, this.soft.particleVelocities());
    return {
      p,
      strain,
      kin,
      energy: integral * this.soft.material().youngModulus,
    };
  }

  // [LAW:one-source-of-truth] A falling strip also carries strain energy
  // and the internal particle motion absent from its rigid pose.
  outgoing(): Transport {
    const { kin, energy } = this.measure();
    return {
      mass: this.mass,
      momentum: kin.momentum,
      angularMomentum: kin.angularMomentumCm,
      energy: kin.totalKineticEnergy + energy,
    };
  }

  sample<K>(key: K, status: Piece<K>["status"]): Fragment<K> {
    const { p, strain, kin, energy } = this.measure();
    const deformation: Deformation<K> = {
      key,
      strain,
      energy,
      withinLimit: strain <= this.limit,
      kineticEnergy: kin.totalKineticEnergy,
    };
    return {
      cut: this.renderCut,
      pivotPx: [0, 0],
      partId: this.partId,
      pieceId: this.pieceId,
      surface: {
        worldPx: this.lattice.surface(p),
        deformation,
      },
      pose: {
        key,
        status,
        interval: [...this.interval],
        size: [...this.lattice.size],
        centre: kin.centre,
        velocity: kin.velocity,
        angle: this.soft.rootBody().rotation(),
        spin: kin.spin,
        mass: this.mass,
        inertia: kin.polarInertia,
      },
    };
  }
}
