import {
  SoftBodyCellModel,
  SoftBodyDesc,
  SoftBodyMaterial,
  SoftBodySolver,
  type SoftBody,
  type World,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Vec } from "./contract.js";
import {
  faceAt,
  pixelsPerMetre,
  pointPx,
  type Bounds,
  type Cut,
  type Triangle,
} from "./geometry.js";
import type { Elasticity } from "./values.js";

// [LAW:domain-language] A bounded strip mesh. Two elements through the
// height let the inside compress while the outside stretches.
const spans = 8,
  rows = 3;
const particles = (spans + 1) * rows;
function uv(i: number): Vec {
  return [Math.floor(i / rows) / spans, (i % rows) / (rows - 1)];
}

export function section(u: number) {
  const start = Math.round(u * spans) * rows;
  return Array.from({ length: rows }, (_, i) => start + i);
}

export function checkStrip(shape: Cut) {
  let area = 0;
  for (const [a, b, c] of shape.uv)
    area += (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area - 2) > 1e-10)
    throw new MotionError(
      "Elastic material needs a continuous rectangular sheet",
    );
}

export function stiffness(law: Elasticity) {
  // The 2D solve integrates over area. Convert Pa to N/m once.
  const value = Math.fround(law.modulus * law.depth);
  if (!(value > 0 && Number.isFinite(value)))
    throw new MotionError("Elastic modulus times depth exceeds solver range");
  return value;
}

export function admitStrip(
  solver: World,
  sheet: Bounds,
  density: number,
  law: Elasticity,
  offset: Vec,
) {
  const [x, y] = sheet.originPx;
  const [width, height] = sheet.sizePx.map((v) => v / pixelsPerMetre) as [
    number,
    number,
  ];
  const mass = Math.fround(width * height * density);
  if (!(Math.fround(mass / particles) > 0 && Number.isFinite(mass)))
    throw new MotionError("Cannot represent the elastic mass");
  const material = new SoftBodyMaterial();
  material.youngModulus = stiffness(law);
  material.poissonRatio = 0;
  // Damping is the explicit particle drag below, measured on the accepted steps.
  material.elasticDampingRatio = 0;
  const desc = SoftBodyDesc.grid(
    {
      x: x / pixelsPerMetre + offset[0] + width / 2,
      y: y / pixelsPerMetre + offset[1] + height / 2,
    },
    { x: width / 2, y: height / 2 },
    spans + 1,
    rows,
  )
    .setCellModel(SoftBodyCellModel.Corotational)
    .setSolver(SoftBodySolver.Fem)
    .setMaterial(material)
    .setMass(mass)
    .setLinearDamping(law.drag)
    .setParticleRadius(Math.min(width / spans, height / (rows - 1)) / 10)
    .setAdditionalPgsIterations(4)
    .setSelfContacts(false);
  const soft = solver.createSoftBody(desc);
  // Each short span provides a local frame for a tool or joint. Rapier
  // owns these frames, including their history and the distribution of loads.
  for (let i = 0; i < spans; i++)
    solver.addSoftBodyCluster(
      soft,
      Array.from({ length: rows * 2 }, (_, j) => i * rows + j),
    );
  return soft;
}

// [LAW:one-source-of-truth] Rapier owns topology and rest lengths. Read
// the inverse rest basis once per triangle, also after a snapshot restore.
function cell(soft: SoftBody, index: number, a: number, b: number, c: number) {
  const A = soft.particleRestPosition(a),
    B = soft.particleRestPosition(b),
    C = soft.particleRestPosition(c);
  const x = B.x - A.x,
    y = B.y - A.y,
    u = C.x - A.x,
    v = C.y - A.y,
    det = x * v - y * u;
  return {
    a,
    b,
    c,
    area: soft.cellRestVolume(index),
    xx: v / det,
    xy: -u / det,
    yx: -y / det,
    yy: x / det,
  };
}

export class Lattice {
  private readonly cells: Array<ReturnType<typeof cell>>;
  readonly cut: Cut;
  constructor(
    private readonly soft: SoftBody,
    readonly size: Vec,
  ) {
    const ids = soft.cells();
    this.cells = Array.from({ length: soft.numCells() }, (_, i) =>
      cell(soft, i, ids[3 * i]!, ids[3 * i + 1]!, ids[3 * i + 2]!),
    );
    const faces = this.cells.map(
      ({ a, b, c }): Triangle => [uv(a), uv(b), uv(c)],
    );
    const sizePx: Vec = [size[0] * pixelsPerMetre, size[1] * pixelsPerMetre];
    this.cut = {
      interval: [0, 1],
      uv: faces,
      triangles: faces.map(([a, b, c]) => [
        pointPx(a, sizePx),
        pointPx(b, sizePx),
        pointPx(c, sizePx),
      ]),
      faces: faces.map((_, i) => i),
    };
  }

  surface(positions: Float32Array) {
    const vertices = Array.from(
      { length: particles },
      (_, i): Vec => [
        positions[2 * i]! * pixelsPerMetre,
        positions[2 * i + 1]! * pixelsPerMetre,
      ],
    );
    return this.cells.map(
      ({ a, b, c }): Triangle => [vertices[a]!, vertices[b]!, vertices[c]!],
    );
  }

  frame([u, v]: Vec) {
    const span = Math.min(spans - 1, Math.floor(u * spans));
    return {
      body: this.soft.clusterProxy(span + 1)!,
      local: [
        (u - (span + 0.5) / spans) * this.size[0],
        (v - 0.5) * this.size[1],
      ] as Vec,
    };
  }

  // Distribute the impulse on the winning triangle using the same
  // barycentric weights as its ink, preserving the impulse and its moment.
  strike(at: Vec, [x, y]: Vec) {
    const i = faceAt(this.cut.uv, at);
    const { a, b, c } = this.cells[i]!;
    const [p, q, r] = this.cut.uv[i]!;
    const cross = (s: Vec, t: Vec) =>
      (s[0] - p[0]) * (t[1] - p[1]) - (s[1] - p[1]) * (t[0] - p[0]);
    const v = cross(at, r) / cross(q, r),
      w = cross(q, at) / cross(q, r);
    const add = (id: number, f: number) =>
      this.soft.applyParticleImpulse(id, { x: f * x, y: f * y }, false);
    add(a, 1 - v - w);
    add(b, v);
    add(c, w);
  }

  // [LAW:one-source-of-truth] Observe Rapier's corotated linear law at
  // zero Poisson ratio. For F = current basis × inverse rest basis, the
  // two principal stretches are half the sum and difference of these
  // norms. Rigid rotation costs nothing. No forces are applied here.
  strain(p: Float32Array) {
    let strain = 0,
      integral = 0;
    for (const { a, b, c, area, xx, xy, yx, yy } of this.cells) {
      const bx = p[2 * b]! - p[2 * a]!,
        by = p[2 * b + 1]! - p[2 * a + 1]!;
      const cx = p[2 * c]! - p[2 * a]!,
        cy = p[2 * c + 1]! - p[2 * a + 1]!;
      const f11 = bx * xx + cx * yx,
        f12 = bx * xy + cx * yy;
      const f21 = by * xx + cy * yx,
        f22 = by * xy + cy * yy;
      const sum = Math.hypot(f11 + f22, f21 - f12) - 2;
      const difference = Math.hypot(f11 - f22, f21 + f12);
      strain = Math.max(strain, (Math.abs(sum) + difference) / 2);
      integral += (area * (sum * sum + difference * difference)) / 4;
    }
    return { strain, integral };
  }
}
