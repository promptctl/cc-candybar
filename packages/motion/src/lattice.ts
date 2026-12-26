import {
  SoftBodyCellModel,
  SoftBodyDesc,
  SoftBodyMaterial,
  SoftBodySolver,
  type RigidBody,
  type SoftBody,
  type World,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Vec } from "./contract.js";
import {
  clipHalfPlane,
  cutArea,
  dedupePolygonLoop,
  faceAt,
  indexAt,
  pixelsPerMetre,
  pointPx,
  polygonSignedArea,
  type Bounds,
  type Cut,
  type Triangle,
} from "./geometry.js";
import type { Elasticity } from "./values.js";

// [LAW:domain-language] A bounded strip mesh. Two elements through the
// height let the inside compress while the outside stretches.
const spans = 8,
  rows = 3;
const gridParticles = (spans + 1) * rows;

// Composite Simpson 1/3 quadrature weights on 8 longitudinal subintervals and
// 2 transverse subintervals integrate polynomials up to degree 3 (mass, CoM,
// and continuum polar rotational inertia M * (W^2 + H^2) / 12) exactly.
const simpsonColWeights = [1, 4, 2, 4, 2, 4, 2, 4, 1].map((w) => w / 24);
const simpsonRowWeights = [1, 4, 1].map((w) => w / 6);

const gridUvs: readonly Vec[] = Array.from(
  { length: gridParticles },
  (_, i): Vec => [Math.floor(i / rows) / spans, (i % rows) / (rows - 1)],
);
const gridUDivs: readonly number[] = Array.from(
  { length: spans + 1 },
  (_, k) => k / spans,
);
const gridClusters: ReadonlyArray<readonly number[]> = Array.from(
  { length: spans },
  (_, i) => Array.from({ length: rows * 2 }, (_, j) => i * rows + j),
);

export function twiceUvArea(faces: readonly Triangle[]): number {
  let area = 0;
  for (const [a, b, c] of faces)
    area += (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return area;
}

export function isUnitRectangle(shape: Cut): boolean {
  if (shape.uv.length !== 2) return false;
  if (shape.interval[0] !== 0 || shape.interval[1] !== 1) return false;
  if (Math.abs(twiceUvArea(shape.uv) - 2) > 1e-10) return false;
  for (const face of shape.uv)
    for (const [u, v] of face)
      if (
        (Math.abs(u) > 1e-10 && Math.abs(u - 1) > 1e-10) ||
        (Math.abs(v) > 1e-10 && Math.abs(v - 1) > 1e-10)
      )
        return false;
  return true;
}

export interface ConnectedPolygonMesh {
  readonly uvs: readonly Vec[];
  readonly cells: Uint32Array;
  readonly sourceFaces: readonly number[];
  readonly uDivs: readonly number[];
  readonly clusters: ReadonlyArray<readonly number[]>;
}

const connectedMeshCache = new WeakMap<Cut, ConnectedPolygonMesh>();

export function getConnectedMesh(shape: Cut): ConnectedPolygonMesh {
  const cached = connectedMeshCache.get(shape);
  if (cached) return cached;
  const built = buildConnectedMesh(shape);
  connectedMeshCache.set(shape, built);
  return built;
}

// [LAW:one-source-of-truth] Deterministically subdivide any connected fitted
// footprint (including RichJS Powerline tips and notches) into a 2-band
// corotational triangle mesh, rejecting disconnected islands or pinch bowties.
export function buildConnectedMesh(shape: Cut): ConnectedPolygonMesh {
  const uMin = shape.interval[0],
    uMax = shape.interval[1];
  const uSpan = uMax - uMin;
  if (!(uSpan > 1e-9))
    throw new MotionError(
      "Elastic material needs a continuous connected sheet",
    );

  // [LAW:dataflow-not-control-flow] Derive horizontal and vertical feature
  // grid lines directly from shape.uv vertices so multi-line Powerline wraps
  // and narrow joiners share exact edge subdivisions without T-junctions.
  const featureUs: number[] = [];
  const featureVs: number[] = [];
  for (const face of shape.uv) {
    for (const [u, v] of face) {
      if (u > uMin + 1e-5 && u < uMax - 1e-5) {
        if (!featureUs.some((existing) => Math.abs(existing - u) < 1e-5))
          featureUs.push(u);
      }
      if (v > 1e-5 && v < 1 - 1e-5) {
        if (!featureVs.some((existing) => Math.abs(existing - v) < 1e-5))
          featureVs.push(v);
      }
    }
  }
  const dedupeSorted = (values: number[], end: number) => {
    values.sort((a, b) => a - b);
    const out = [values[0]!];
    for (let i = 1; i < values.length; i++)
      if (values[i]! - out.at(-1)! > 1e-5) out.push(values[i]!);
    if (out.at(-1)! < end - 1e-6) out.push(end);
    return out;
  };

  const rawDivs: number[] = [uMin, uMax, ...featureUs];
  const step = uSpan / spans;
  for (let k = 1; k < spans; k++) {
    const candidate = uMin + k * step;
    if (!featureUs.some((f) => Math.abs(f - candidate) < 0.38 * step))
      rawDivs.push(candidate);
  }
  const uDivs = dedupeSorted(rawDivs, uMax);
  const baseVDivs = dedupeSorted([0, 1, ...featureVs], 1);
  const vDivs: number[] = [baseVDivs[0]!];
  for (let i = 0; i + 1 < baseVDivs.length; i++) {
    const lo = baseVDivs[i]!,
      hi = baseVDivs[i + 1]!;
    if (hi - lo > 0.6) vDivs.push(0.5 * (lo + hi));
    vDivs.push(hi);
  }
  const uvs: Vec[] = [];
  const vertexByKey = new Map<string, number>();
  const quantKey = ([u, v]: Vec) =>
    `${Math.round(u * 1e7)}:${Math.round(v * 1e7)}`;
  const internVertex = (pt: Vec): number => {
    const key = quantKey(pt);
    const found = vertexByKey.get(key);
    if (found !== undefined) return found;
    const idx = uvs.length;
    uvs.push(pt);
    vertexByKey.set(key, idx);
    return idx;
  };

  const triIds: number[] = [];
  const sourceFaces: number[] = [];

  for (let col = 0; col + 1 < uDivs.length; col++) {
    const left = uDivs[col]!,
      right = uDivs[col + 1]!;
    for (let row = 0; row + 1 < vDivs.length; row++) {
      const top = vDivs[row]!,
        bot = vDivs[row + 1]!;
      for (const [fIdx, face] of shape.uv.entries()) {
        let poly: readonly Vec[] = face;
        for (const [nx, ny, off] of [
          [-1, 0, -left],
          [1, 0, right],
          [0, -1, -top],
          [0, 1, bot],
        ] as const) {
          poly = clipHalfPlane(poly, nx, ny, off);
          if (poly.length < 3) break;
        }
        if (poly.length < 3 || polygonSignedArea(poly) <= 1e-10) continue;

        const deduped = dedupePolygonLoop(poly, 1e-6);
        if (deduped.length < 3) continue;

        const clean: Vec[] = [];
        for (let k = 0; k < deduped.length; k++) {
          const prev = deduped[(k + deduped.length - 1) % deduped.length]!;
          const cur = deduped[k]!;
          const next = deduped[(k + 1) % deduped.length]!;
          const base = Math.hypot(next[0] - prev[0], next[1] - prev[1]);
          if (base <= 1e-6) continue;
          const cross =
            (cur[0] - prev[0]) * (next[1] - prev[1]) -
            (cur[1] - prev[1]) * (next[0] - prev[0]);
          if (Math.abs(cross) / base > 1e-4) clean.push(cur);
        }
        if (clean.length < 3) continue;

        const i0 = internVertex(clean[0]!);
        for (let i = 2; i < clean.length; i++) {
          const a = clean[0]!,
            b = clean[i - 1]!,
            c = clean[i]!;
          const twice =
            (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
          if (twice <= 1e-6) continue;
          const i1 = internVertex(b),
            i2 = internVertex(c);
          if (i0 === i1 || i1 === i2 || i2 === i0) continue;
          triIds.push(i0, i1, i2);
          sourceFaces.push(shape.faces[fIdx] ?? fIdx);
        }
      }
    }
  }

  const numTris = triIds.length / 3;
  if (numTris < 1)
    throw new MotionError(
      "Elastic material needs a continuous connected sheet",
    );

  // Verify edge-connectivity across all triangles AND around every vertex
  // so disconnected islands and pinch-only bowties are rejected at admission.
  const edgeToTris = new Map<string, number[]>();
  const triEdgeKeys: Array<readonly [string, string, string]> = [];
  const vertToTris = Array.from({ length: uvs.length }, (): number[] => []);
  const edgeKey = (u: number, v: number) => (u < v ? `${u}:${v}` : `${v}:${u}`);
  for (let t = 0; t < numTris; t++) {
    const a = triIds[3 * t]!,
      b = triIds[3 * t + 1]!,
      c = triIds[3 * t + 2]!;
    vertToTris[a]!.push(t);
    vertToTris[b]!.push(t);
    vertToTris[c]!.push(t);
    const keys = [edgeKey(a, b), edgeKey(b, c), edgeKey(c, a)] as const;
    triEdgeKeys.push(keys);
    for (const k of keys) {
      const list = edgeToTris.get(k);
      if (list) list.push(t);
      else edgeToTris.set(k, [t]);
    }
  }

  const visited = new Uint8Array(numTris);
  const queue = [0];
  visited[0] = 1;
  let seen = 0;
  while (queue.length) {
    const cur = queue.pop()!;
    seen++;
    for (const k of triEdgeKeys[cur]!)
      for (const nb of edgeToTris.get(k)!)
        if (!visited[nb]) {
          visited[nb] = 1;
          queue.push(nb);
        }
  }
  if (seen !== numTris)
    throw new MotionError(
      "Elastic material needs a continuous connected sheet",
    );

  for (const incident of vertToTris) {
    if (incident.length <= 1) continue;
    const fanSet = new Set(incident);
    const fanQueue = [incident[0]!];
    fanSet.delete(incident[0]!);
    while (fanQueue.length) {
      const cur = fanQueue.pop()!;
      for (const k of triEdgeKeys[cur]!)
        for (const nb of edgeToTris.get(k)!)
          if (fanSet.delete(nb)) fanQueue.push(nb);
    }
    if (fanSet.size > 0)
      throw new MotionError(
        "Elastic material needs a continuous connected sheet",
      );
  }

  const clusters: number[][] = [];
  for (let col = 0; col + 1 < uDivs.length; col++) {
    const left = uDivs[col]! - 1e-6,
      right = uDivs[col + 1]! + 1e-6;
    const members: number[] = [];
    for (let i = 0; i < uvs.length; i++) {
      const u = uvs[i]![0];
      if (u >= left && u <= right) members.push(i);
    }
    if (members.length > 0) clusters.push(members);
  }

  return {
    uvs,
    cells: new Uint32Array(triIds),
    sourceFaces,
    uDivs,
    clusters,
  };
}

export function checkStrip(shape: Cut) {
  if (isUnitRectangle(shape)) return;
  getConnectedMesh(shape);
}

export function stiffness(law: Elasticity) {
  // The 2D solve integrates over area. Convert Pa to N/m once.
  const value = Math.fround(law.modulus * law.depth);
  if (!(value > 0 && Number.isFinite(value)))
    throw new MotionError("Elastic modulus times depth exceeds solver range");
  return value;
}

// [LAW:one-source-of-truth] Integrate exact 2D continuum area, centre of mass,
// and polar moment of inertia over the fitted triangle footprint so soft-body
// particle masses match post-fracture rigid fragment mass and Steiner inertia.
function continuumMoments(
  shape: Cut,
  width: number,
  height: number,
  density: number,
) {
  let area = 0,
    firstX = 0,
    firstY = 0,
    secondOrigin = 0;
  for (const [ua, ub, uc] of shape.uv) {
    const ax = ua[0] * width,
      ay = ua[1] * height;
    const bx = ub[0] * width,
      by = ub[1] * height;
    const cx = uc[0] * width,
      cy = uc[1] * height;
    const triArea = 0.5 * ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
    if (!(triArea > 0)) continue;
    area += triArea;
    firstX += (triArea * (ax + bx + cx)) / 3;
    firstY += (triArea * (ay + by + cy)) / 3;
    const normSum =
      ax * ax +
      ay * ay +
      bx * bx +
      by * by +
      cx * cx +
      cy * cy +
      ax * bx +
      ay * by +
      bx * cx +
      by * cy +
      cx * ax +
      cy * ay;
    secondOrigin += (triArea * normSum) / 6;
  }
  const comX = area > 0 ? firstX / area : width / 2;
  const comY = area > 0 ? firstY / area : height / 2;
  const mass = density * area;
  const polarArea = Math.max(
    0,
    secondOrigin - area * (comX * comX + comY * comY),
  );
  return { mass, comX, comY, polarInertia: density * polarArea };
}

function solveSymmetric3x3(
  a00: number,
  a01: number,
  a02: number,
  a11: number,
  a12: number,
  a22: number,
  b0: number,
  b1: number,
  b2: number,
): readonly [number, number, number] | undefined {
  const c00 = a11 * a22 - a12 * a12;
  const c01 = a02 * a12 - a01 * a22;
  const c02 = a01 * a12 - a02 * a11;
  const c11 = a00 * a22 - a02 * a02;
  const c12 = a01 * a02 - a00 * a12;
  const c22 = a00 * a11 - a01 * a01;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!(Math.abs(det) > 1e-24)) return undefined;
  return [
    (c00 * b0 + c01 * b1 + c02 * b2) / det,
    (c01 * b0 + c11 * b1 + c12 * b2) / det,
    (c02 * b0 + c12 * b1 + c22 * b2) / det,
  ];
}

// Maximum-entropy exponential tilting w_i = w0_i * exp(l1 * xi + l2 * eta + l3 * rho2)
// preserves strictly positive FEM vertex masses while matching continuum (M, Cx, Cy, I_cm).
function momentMatchedMasses(
  priorWeights: Float64Array,
  uvs: readonly Vec[],
  width: number,
  height: number,
  targetMass: number,
  comX: number,
  comY: number,
  targetPolarInertia: number,
): Float32Array {
  const n = priorWeights.length;
  const radSq = targetMass > 0 ? targetPolarInertia / targetMass : 0;
  const rScale = radSq > 1e-18 ? Math.sqrt(radSq) : 1;
  const xi = new Float64Array(n);
  const eta = new Float64Array(n);
  const rho2 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dx = (uvs[i]![0] * width - comX) / rScale;
    const dy = (uvs[i]![1] * height - comY) / rScale;
    xi[i] = dx;
    eta[i] = dy;
    rho2[i] = dx * dx + dy * dy - 1;
  }

  let l1 = 0,
    l2 = 0,
    l3 = 0;
  const p = new Float64Array(n);

  const evalPot = (a1: number, a2: number, a3: number) => {
    let maxArg = -Infinity;
    for (let i = 0; i < n; i++) {
      const arg = a1 * xi[i]! + a2 * eta[i]! + a3 * rho2[i]!;
      if (arg > maxArg) maxArg = arg;
    }
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const val =
        priorWeights[i]! *
        Math.exp(a1 * xi[i]! + a2 * eta[i]! + a3 * rho2[i]! - maxArg);
      p[i] = val;
      sum += val;
    }
    for (let i = 0; i < n; i++) p[i]! /= sum;
    return maxArg + Math.log(sum);
  };

  if (radSq > 1e-18) {
    let pot = evalPot(l1, l2, l3);
    for (let iter = 0; iter < 12; iter++) {
      let g0 = 0,
        g1 = 0,
        g2 = 0;
      for (let i = 0; i < n; i++) {
        const pi = p[i]!;
        g0 += pi * xi[i]!;
        g1 += pi * eta[i]!;
        g2 += pi * rho2[i]!;
      }
      if (Math.max(Math.abs(g0), Math.abs(g1), Math.abs(g2)) <= 1e-12) break;
      let h00 = 1e-10,
        h01 = 0,
        h02 = 0,
        h11 = 1e-10,
        h12 = 0,
        h22 = 1e-10;
      for (let i = 0; i < n; i++) {
        const pi = p[i]!;
        const d0 = xi[i]! - g0;
        const d1 = eta[i]! - g1;
        const d2 = rho2[i]! - g2;
        h00 += pi * d0 * d0;
        h01 += pi * d0 * d1;
        h02 += pi * d0 * d2;
        h11 += pi * d1 * d1;
        h12 += pi * d1 * d2;
        h22 += pi * d2 * d2;
      }
      const step = solveSymmetric3x3(h00, h01, h02, h11, h12, h22, g0, g1, g2);
      if (!step) break;
      let alpha = 1;
      while (alpha >= 1 / 64) {
        const cand1 = l1 - alpha * step[0];
        const cand2 = l2 - alpha * step[1];
        const cand3 = l3 - alpha * step[2];
        if (Math.max(Math.abs(cand1), Math.abs(cand2), Math.abs(cand3)) <= 20) {
          const nextPot = evalPot(cand1, cand2, cand3);
          if (nextPot <= pot + 1e-14) {
            l1 = cand1;
            l2 = cand2;
            l3 = cand3;
            pot = nextPot;
            break;
          }
        }
        alpha *= 0.5;
      }
      if (alpha < 1 / 64) {
        evalPot(l1, l2, l3);
        break;
      }
    }
  } else {
    evalPot(0, 0, 0);
  }

  const masses = new Float32Array(n);
  let widestIdx = 0;
  const floorMass = targetMass / (n * 128);
  for (let i = 0; i < n; i++) {
    const m = Math.max(floorMass, targetMass * p[i]!);
    masses[i] = Math.fround(m);
    if (!(masses[i]! > 0 && Number.isFinite(masses[i]!)))
      throw new MotionError("Cannot represent the elastic mass");
    if (masses[i]! > masses[widestIdx]!) widestIdx = i;
  }
  let sumOthers = 0;
  for (let i = 0; i < n; i++) if (i !== widestIdx) sumOthers += masses[i]!;
  const targetF32 = Math.fround(targetMass);
  if (targetF32 > sumOthers)
    masses[widestIdx] = Math.fround(targetF32 - sumOthers);
  return masses;
}

export function admitStrip(
  solver: World,
  sheet: Bounds,
  shape: Cut,
  density: number,
  law: Elasticity,
  offset: Vec,
) {
  const [x, y] = sheet.originPx;
  const [width, height] = sheet.sizePx.map((v) => v / pixelsPerMetre) as [
    number,
    number,
  ];
  const material = new SoftBodyMaterial();
  material.youngModulus = stiffness(law);
  material.poissonRatio = 0;
  // Damping is the explicit particle drag below, measured on the accepted steps.
  material.elasticDampingRatio = 0;

  // [LAW:single-enforcer] Configure corotational FEM solver parameters and
  // cluster frames in one place across rectangular grid and custom polygon strips.
  const finishStrip = (
    desc: SoftBodyDesc,
    masses: Float32Array,
    clusters: ReadonlyArray<readonly number[]>,
  ) => {
    const soft = solver.createSoftBody(
      desc
        .setMasses(masses)
        .setCellModel(SoftBodyCellModel.Corotational)
        .setSolver(SoftBodySolver.Fem)
        .setMaterial(material)
        .setLinearDamping(law.drag)
        .setParticleRadius(Math.min(width / spans, height / (rows - 1)) / 10)
        .setAdditionalPgsIterations(4)
        .setSelfContacts(false),
    );
    for (const cluster of clusters)
      solver.addSoftBodyCluster(soft, [...cluster]);
    return soft;
  };

  if (isUnitRectangle(shape)) {
    const mass = Math.fround(width * height * density);
    if (!(Math.fround(mass / gridParticles) > 0 && Number.isFinite(mass)))
      throw new MotionError("Cannot represent the elastic mass");
    const simpsonPrior = new Float64Array(gridParticles);
    for (let i = 0; i < gridParticles; i++) {
      simpsonPrior[i] =
        simpsonColWeights[Math.floor(i / rows)]! * simpsonRowWeights[i % rows]!;
    }
    const masses = momentMatchedMasses(
      simpsonPrior,
      gridUvs,
      width,
      height,
      mass,
      width / 2,
      height / 2,
      (mass * (width * width + height * height)) / 12,
    );
    return finishStrip(
      SoftBodyDesc.grid(
        {
          x: x / pixelsPerMetre + offset[0] + width / 2,
          y: y / pixelsPerMetre + offset[1] + height / 2,
        },
        { x: width / 2, y: height / 2 },
        spans + 1,
        rows,
      ),
      masses,
      gridClusters,
    );
  }

  const mesh = getConnectedMesh(shape);
  const count = mesh.uvs.length;
  const totalMass = density * cutArea(shape);
  if (!(Math.fround(totalMass / count) > 0 && Number.isFinite(totalMass)))
    throw new MotionError("Cannot represent the elastic mass");

  const positions = new Float32Array(count * 2);
  const originX = x / pixelsPerMetre + offset[0];
  const originY = y / pixelsPerMetre + offset[1];
  for (let i = 0; i < count; i++) {
    const [u, v] = mesh.uvs[i]!;
    positions[2 * i] = originX + u * width;
    positions[2 * i + 1] = originY + v * height;
  }

  const priorWeights = new Float64Array(count);
  const numCells = mesh.cells.length / 3;
  for (let c = 0; c < numCells; c++) {
    const a = mesh.cells[3 * c]!,
      b = mesh.cells[3 * c + 1]!,
      d = mesh.cells[3 * c + 2]!;
    const [ua, va] = mesh.uvs[a]!,
      [ub, vb] = mesh.uvs[b]!,
      [ud, vd] = mesh.uvs[d]!;
    const cellArea =
      0.5 *
      Math.abs(
        (ub - ua) * width * ((vd - va) * height) -
          (vb - va) * height * ((ud - ua) * width),
      );
    const share = (density * cellArea) / 3;
    priorWeights[a]! += share;
    priorWeights[b]! += share;
    priorWeights[d]! += share;
  }
  for (let i = 0; i < count; i++)
    priorWeights[i] = Math.max(totalMass / (count * 64), priorWeights[i]!);

  const moments = continuumMoments(shape, width, height, density);
  return finishStrip(
    new SoftBodyDesc(positions).setCells(mesh.cells),
    momentMatchedMasses(
      priorWeights,
      mesh.uvs,
      width,
      height,
      totalMass,
      moments.comX,
      moments.comY,
      moments.polarInertia,
    ),
    mesh.clusters,
  );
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
    index,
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

type CellBasis = ReturnType<typeof cell>;

function measureCell(
  { a, b, c, area, xx, xy, yx, yy }: CellBasis,
  p: Float32Array,
) {
  const ax = p[2 * a]!,
    ay = p[2 * a + 1]!;
  const bx = p[2 * b]! - ax,
    by = p[2 * b + 1]! - ay;
  const cx = p[2 * c]! - ax,
    cy = p[2 * c + 1]! - ay;
  const f11 = bx * xx + cx * yx,
    f12 = bx * xy + cx * yy;
  const f21 = by * xx + cy * yx,
    f22 = by * xy + cy * yy;
  const sum = Math.hypot(f11 + f22, f21 - f12) - 2;
  const difference = Math.hypot(f11 - f22, f21 + f12);
  return {
    ax,
    ay,
    bx,
    by,
    cx,
    cy,
    maxStrain: (Math.abs(sum) + difference) / 2,
    quad: (area * (sum * sum + difference * difference)) / 4,
  };
}

function closestPointOnSegment(a: Vec, b: Vec, p: Vec): Vec {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (!(lenSq > 0)) return a;
  const t = Math.max(
    0,
    Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq),
  );
  return [a[0] + t * dx, a[1] + t * dy];
}

function closestPointOnTriangle([a, b, c]: Triangle, p: Vec): Vec {
  let best = a;
  let bestDistSq = Infinity;
  for (const [e0, e1] of [
    [a, b],
    [b, c],
    [c, a],
  ] as const) {
    const cand = closestPointOnSegment(e0, e1, p);
    const d2 = (cand[0] - p[0]) ** 2 + (cand[1] - p[1]) ** 2;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = cand;
    }
  }
  return best;
}

export interface CellStrainObservation {
  readonly index: number;
  readonly uvCentroid: Vec;
  readonly worldCentroid: Vec;
  readonly area: number;
  readonly maxStrain: number;
  readonly strainStress: number;
  readonly elasticEnergy: number;
}

export interface LatticeKinematicsSample {
  readonly world: Vec;
  readonly velocity: Vec;
  readonly angle: number;
  readonly spin: number;
}

export class Lattice {
  private readonly cells: CellBasis[];
  private readonly particleUvs: readonly Vec[];
  private readonly uDivs: readonly number[];
  private readonly clusters: ReadonlyArray<readonly number[]>;
  readonly particleMasses: Float64Array;
  readonly totalMass: number;
  private readonly boundaryEdges: Array<
    { readonly cellIndex: number; readonly length: number } | undefined
  > = [];
  readonly cut: Cut;

  constructor(
    private readonly soft: SoftBody,
    readonly size: Vec,
    admittedShape?: Cut,
  ) {
    const count = soft.numParticles();
    const ids = soft.cells();
    this.cells = Array.from({ length: soft.numCells() }, (_, i) =>
      cell(soft, i, ids[3 * i]!, ids[3 * i + 1]!, ids[3 * i + 2]!),
    );
    const mesh =
      !admittedShape || isUnitRectangle(admittedShape)
        ? {
            uvs: gridUvs.slice(0, count),
            uDivs: gridUDivs,
            clusters: gridClusters,
            sourceFaces: this.cells.map(({ a, b, c }) => {
              if (!admittedShape) return 0;
              const ua = gridUvs[a]!,
                ub = gridUvs[b]!,
                uc = gridUvs[c]!;
              return Math.max(
                0,
                indexAt(admittedShape.uv, [
                  (ua[0] + ub[0] + uc[0]) / 3,
                  (ua[1] + ub[1] + uc[1]) / 3,
                ]),
              );
            }),
          }
        : getConnectedMesh(admittedShape);
    this.particleUvs = mesh.uvs;
    this.uDivs = mesh.uDivs;
    this.clusters = mesh.clusters;

    this.particleMasses = new Float64Array(count);
    let mSum = 0;
    for (let i = 0; i < count; i++) {
      const m = soft.particleMass(i);
      this.particleMasses[i] = m;
      mSum += m;
    }
    this.totalMass = mSum;

    const faces = this.cells.map(
      ({ a, b, c }): Triangle => [
        this.particleUvs[a]!,
        this.particleUvs[b]!,
        this.particleUvs[c]!,
      ],
    );
    const sizePx: Vec = [size[0] * pixelsPerMetre, size[1] * pixelsPerMetre];
    this.cut = {
      interval: admittedShape ? [...admittedShape.interval] : [0, 1],
      uv: faces,
      triangles: faces.map(([a, b, c]) => [
        pointPx(a, sizePx),
        pointPx(b, sizePx),
        pointPx(c, sizePx),
      ]),
      faces: [...mesh.sourceFaces],
    };

    // Map each boundary collider segment `meshIndices(0)` to its owning cell and rest length.
    const edgeToCell = new Map<string, number>();
    const edgeKey = (u: number, v: number) =>
      u < v ? `${u}:${v}` : `${v}:${u}`;
    for (const c of this.cells) {
      edgeToCell.set(edgeKey(c.a, c.b), c.index);
      edgeToCell.set(edgeKey(c.b, c.c), c.index);
      edgeToCell.set(edgeKey(c.c, c.a), c.index);
    }
    const meshEdges = soft.meshIndices(0);
    for (let e = 0; e + 1 < meshEdges.length; e += 2) {
      const p0 = meshEdges[e]!,
        p1 = meshEdges[e + 1]!;
      const cIdx = edgeToCell.get(edgeKey(p0, p1));
      const r0 = soft.particleRestPosition(p0),
        r1 = soft.particleRestPosition(p1);
      const len = Math.hypot(r1.x - r0.x, r1.y - r0.y);
      this.boundaryEdges.push(
        cIdx !== undefined && len > 0
          ? { cellIndex: cIdx, length: len }
          : undefined,
      );
    }
  }

  // [LAW:single-enforcer] Select one discrete cross-section column so adjacent
  // welds never silently share half a column.
  clampParticles(u: number): number[] {
    let bestU = this.particleUvs[0]![0];
    let minDist = Math.abs(bestU - u);
    for (const [pu] of this.particleUvs) {
      const d = Math.abs(pu - u);
      if (d < minDist) {
        minDist = d;
        bestU = pu;
      }
    }
    const chosen: number[] = [];
    for (let i = 0; i < this.particleUvs.length; i++) {
      if (Math.abs(this.particleUvs[i]![0] - bestU) <= 1e-5) chosen.push(i);
    }
    return chosen;
  }

  boundaryEdge(edgeIndex: number) {
    return this.boundaryEdges[edgeIndex];
  }

  surface(positions: Float32Array) {
    const count = this.particleUvs.length;
    const vertices = Array.from(
      { length: count },
      (_, i): Vec => [
        positions[2 * i]! * pixelsPerMetre,
        positions[2 * i + 1]! * pixelsPerMetre,
      ],
    );
    return this.cells.map(
      ({ a, b, c }): Triangle => [vertices[a]!, vertices[b]!, vertices[c]!],
    );
  }

  frame([u, v]: Vec): { body: RigidBody; local: Vec } {
    const { uDivs, clusters } = this;
    let col = 0;
    for (let k = 0; k + 1 < uDivs.length; k++) {
      if (u >= uDivs[k]! && u < uDivs[k + 1]!) {
        col = Math.min(k, clusters.length - 1);
        break;
      }
      if (u >= uDivs[k + 1]!) col = Math.min(k, clusters.length - 1);
    }
    const members = clusters[col]!;
    let sumM = 0,
      cx = 0,
      cy = 0;
    for (const id of members) {
      const m = this.particleMasses[id]!;
      const [pu, pv] = this.particleUvs[id]!;
      sumM += m;
      cx += m * pu * this.size[0];
      cy += m * pv * this.size[1];
    }
    const proxy = this.soft.clusterProxy(col + 1) ?? this.soft.rootBody();
    return {
      body: proxy,
      local: [
        u * this.size[0] - (sumM > 0 ? cx / sumM : 0.5 * this.size[0]),
        v * this.size[1] - (sumM > 0 ? cy / sumM : 0.5 * this.size[1]),
      ],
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
    return i;
  }

  // [LAW:one-source-of-truth] Resolve interior continuum points directly and
  // project non-convex fragment centres of mass (such as a Powerline V-notch)
  // onto the nearest boundary triangle of the admitted lattice.
  private projectToCell(at: Vec): { readonly index: number; readonly uv: Vec } {
    const hit = indexAt(this.cut.uv, at);
    if (hit >= 0) return { index: hit, uv: at };
    let bestIndex = 0;
    let bestUv = this.cut.uv[0]![0];
    let bestDistSq = Infinity;
    for (let i = 0; i < this.cut.uv.length; i++) {
      const cand = closestPointOnTriangle(this.cut.uv[i]!, at);
      const d2 = (cand[0] - at[0]) ** 2 + (cand[1] - at[1]) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIndex = i;
        bestUv = cand;
      }
    }
    return { index: bestIndex, uv: bestUv };
  }

  // [LAW:one-source-of-truth] Observe Rapier's corotated linear law at
  // zero Poisson ratio. For F = current basis × inverse rest basis, the
  // two principal stretches are half the sum and difference of these
  // norms. Rigid rotation costs nothing. No forces are applied here.
  strain(p: Float32Array) {
    let strain = 0,
      integral = 0;
    for (const c of this.cells) {
      const m = measureCell(c, p);
      if (m.maxStrain > strain) strain = m.maxStrain;
      integral += m.quad;
    }
    return { strain, integral };
  }

  inspectCells(
    p: Float32Array,
    stiffness2d: number,
    depth: number,
  ): readonly CellStrainObservation[] {
    const modulus3d = depth > 0 ? stiffness2d / depth : 0;
    return this.cells.map((c) => {
      const m = measureCell(c, p);
      const [ua, ub, uc] = this.cut.uv[c.index]!;
      return {
        index: c.index,
        uvCentroid: [(ua[0] + ub[0] + uc[0]) / 3, (ua[1] + ub[1] + uc[1]) / 3],
        worldCentroid: [m.ax + (m.bx + m.cx) / 3, m.ay + (m.by + m.cy) / 3],
        area: c.area,
        maxStrain: m.maxStrain,
        strainStress: modulus3d * m.maxStrain,
        elasticEnergy: m.quad * stiffness2d,
      };
    });
  }

  kinematicsAt(
    rawUv: Vec,
    p: Float32Array,
    v: Float32Array,
    fallbackSpin: number,
  ): LatticeKinematicsSample {
    const { index: idx, uv } = this.projectToCell(rawUv);
    const { a, b, c, xx, xy, yx, yy } = this.cells[idx]!;
    const [pa, pb, pc] = this.cut.uv[idx]!;
    const cross = (s: Vec, t: Vec) =>
      (s[0] - pa[0]) * (t[1] - pa[1]) - (s[1] - pa[1]) * (t[0] - pa[0]);
    const denom = cross(pb, pc);
    const wb = denom !== 0 ? cross(uv, pc) / denom : 1 / 3;
    const wc = denom !== 0 ? cross(pb, uv) / denom : 1 / 3;
    const wa = 1 - wb - wc;

    const ax = p[2 * a]!,
      ay = p[2 * a + 1]!;
    const bx = p[2 * b]!,
      by = p[2 * b + 1]!;
    const cx = p[2 * c]!,
      cy = p[2 * c + 1]!;
    const vax = v[2 * a]!,
      vay = v[2 * a + 1]!;
    const vbx = v[2 * b]!,
      vby = v[2 * b + 1]!;
    const vcx = v[2 * c]!,
      vcy = v[2 * c + 1]!;

    const world: Vec = [
      wa * ax + wb * bx + wc * cx,
      wa * ay + wb * by + wc * cy,
    ];
    const velocity: Vec = [
      wa * vax + wb * vbx + wc * vcx,
      wa * vay + wb * vby + wc * vcy,
    ];

    const dbx = bx - ax,
      dby = by - ay;
    const dcx = cx - ax,
      dcy = cy - ay;
    const f11 = dbx * xx + dcx * yx,
      f12 = dbx * xy + dcx * yy;
    const f21 = dby * xx + dcy * yx,
      f22 = dby * xy + dcy * yy;
    const angle = Math.atan2(f21 - f12, f11 + f22);

    // Spatial velocity gradient L = (dv / dX) * F^{-1}; vorticity spin = (L21 - L12) / 2.
    const detF = f11 * f22 - f12 * f21;
    let spin = fallbackSpin;
    if (Math.abs(detF) > 1e-6) {
      const dvxX = (vbx - vax) * xx + (vcx - vax) * yx;
      const dvxY = (vbx - vax) * xy + (vcx - vax) * yy;
      const dvyX = (vby - vay) * xx + (vcy - vay) * yx;
      const dvyY = (vby - vay) * xy + (vcy - vay) * yy;
      const inv11 = f22 / detF,
        inv12 = -f12 / detF;
      const inv21 = -f21 / detF,
        inv22 = f11 / detF;
      const l12 = dvxX * inv12 + dvxY * inv22;
      const l21 = dvyX * inv11 + dvyY * inv21;
      const localSpin = 0.5 * (l21 - l12);
      if (Number.isFinite(localSpin)) spin = localSpin;
    }
    return { world, velocity, angle, spin };
  }
}
