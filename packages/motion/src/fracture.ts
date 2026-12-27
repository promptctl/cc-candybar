import Delaunator from "delaunator";
import type { ContactLossTicket } from "./contacts.js";
import {
  MotionError,
  type Deformation,
  type Fracture,
  type FractureState,
  type Piece,
  type Vec,
} from "./contract.js";
import type { Elastic } from "./elastic.js";
import {
  clipHalfPlane,
  clipToTriangle,
  contains,
  cutArea,
  cut,
  pointPx,
  dedupePolygonLoop,
  faceAt,
  pixelsPerMetre,
  polygonSignedArea,
  type Bounds,
  type Cut,
  type Triangle,
} from "./geometry.js";
import { DissipationBudget, type SplitThermalChild } from "./thermal.js";
import type { Elasticity, FractureSettings, Press } from "./values.js";

export interface StrikeStimulus {
  readonly uv: Vec;
  readonly impulse: Vec;
}

export interface VoronoiCell {
  readonly id: number;
  readonly cut: Cut;
  readonly area: number;
  readonly perimeter: number;
  readonly uvCentroid: Vec;
  readonly pxCentroid: Vec;
  readonly epicentreDist: number;
  readonly boundaries: ReadonlyArray<{
    readonly neighbor: number;
    readonly lengthPx: number;
  }>;
}

export interface SpawnedRigidHandle {
  readonly partId: number;
  readonly mass: number;
  readonly area: number;
  readonly interval: Vec;
  readonly pivotPx: Vec;
  readonly inertia: number;
  readonly centre: Vec;
  readonly angle: number;
  readonly velocity: Vec;
  readonly spin: number;
  readonly kineticEnergy: number;
  worldPoint(pointPx: Vec): Vec;
  velocityAtPoint(centre: Vec): Vec;
  setCentreAndAngle(centre: Vec, angle: number): Vec;
  setKinematics(
    velocity: Vec,
    spin: number,
  ): {
    readonly velocity: Vec;
    readonly spin: number;
  };
  retire(): void;
}

export type SpawnRigidFn<R extends SpawnedRigidHandle> = (
  cut: Cut,
  mass: number,
  isRemnant: boolean,
) => R;

export type SplitRemnant<R> =
  | {
      readonly state: "propagating";
      readonly rigid: R;
      readonly cells: readonly VoronoiCell[];
      readonly perimeter: number;
      storedElastic: number;
    }
  | {
      readonly state: "anchored";
      readonly rigid: R;
    };

// [LAW:types-are-the-program] Discriminate initial soft-body lattice rupture
// from progressive rigid-remnant splitting so callers pass one self-consistent
// fracturing carrier instead of paired source and parent-body arguments.
export type SplitCarrier<R extends SpawnedRigidHandle> =
  | InitiationCandidate
  | {
      readonly kind: "remnant";
      readonly remnant: Extract<
        SplitRemnant<R>,
        { readonly state: "propagating" }
      >;
      readonly epicentrePx: Vec;
    };

function sampleCarrier<R extends SpawnedRigidHandle>(carrier: SplitCarrier<R>) {
  if (carrier.kind === "elastic") {
    const { strip, originWorld, elasticEnergy, kin, at } = carrier;
    return {
      partId: strip.partId,
      parentPerimeter: carrier.pattern.parentPerimeter,
      mass: strip.mass,
      centre: kin.centre,
      momentum: kin.momentum,
      angularMomentumCm: kin.angularMomentumCm,
      totalKineticEnergy: kin.totalKineticEnergy,
      internalKineticEnergy: kin.internalKineticEnergy,
      elasticEnergy,
      originWorld,
      sampleChildren: (children: readonly R[]) =>
        strip.lattice.project(children, (index, uv) => {
          const { world: centre, angle, velocity, spin } = at(index, uv);
          return { centre, angle, velocity, spin };
        }),
    };
  }
  const { remnant, epicentrePx } = carrier;
  const { rigid } = remnant;
  const { mass, velocity: vel, spin, angle, centre } = rigid;
  // [LAW:one-source-of-truth] Transform the material-frame epicentre through
  // the splitting remnant's live rigid pose for frame-indifferent propagation.
  return {
    partId: rigid.partId,
    parentPerimeter: remnant.perimeter,
    mass,
    centre,
    momentum: [mass * vel[0], mass * vel[1]] as Vec,
    angularMomentumCm: rigid.inertia * spin,
    totalKineticEnergy: rigid.kineticEnergy,
    internalKineticEnergy: 0,
    elasticEnergy: remnant.storedElastic,
    originWorld: rigid.worldPoint(epicentrePx),
    sampleChildren: (children: readonly R[]) =>
      children.map(({ pivotPx }) => {
        const childCentre = rigid.worldPoint(pivotPx);
        return {
          centre: childCentre,
          angle,
          velocity: rigid.velocityAtPoint(childCentre),
          spin,
        };
      }),
  };
}

// [LAW:effects-at-boundaries] Deterministic FNV-1a + Mulberry32 microstructure
// seeding from control key and rest footprint keeps fracture repeatable across
// runs, forks, and browser/in-process suites with zero ambient randomness.
function hashMicrostructure(key: string, shape: Cut, sizePx: Vec): number {
  let h = 0x811c9dc5;
  const mix = (n: number) => {
    h ^= n & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (n >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (n >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (n >>> 24) & 0xff;
    h = Math.imul(h, 0x01000193);
  };
  for (let i = 0; i < key.length; i++) mix(key.charCodeAt(i));
  mix(Math.round(sizePx[0] * 100));
  mix(Math.round(sizePx[1] * 100));
  for (const face of shape.uv) {
    for (const [u, v] of face) {
      mix(Math.round(u * 1e5));
      mix(Math.round(v * 1e5));
    }
  }
  return h >>> 0 || 0x9e3779b9;
}

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// [LAW:single-enforcer] Validate float32 triangle orientation at the worst-case
// sheet-wide binary32 exponent bin [2 * maxDim, 3 * maxDim] so every admitted
// Voronoi face remains strictly positive under any local or merged interval.
function isValidFloat32FaceEverywhere(
  [a, b, c]: Triangle,
  w: number,
  h: number,
): boolean {
  const shift = 2 * Math.max(w, h, 1);
  const x0 = Math.fround((a[0] + shift) / pixelsPerMetre);
  const y0 = Math.fround((a[1] + shift) / pixelsPerMetre);
  const ax = Math.fround(Math.fround((b[0] + shift) / pixelsPerMetre) - x0);
  const ay = Math.fround(Math.fround((b[1] + shift) / pixelsPerMetre) - y0);
  const bx = Math.fround(Math.fround((c[0] + shift) / pixelsPerMetre) - x0);
  const by = Math.fround(Math.fround((c[1] + shift) / pixelsPerMetre) - y0);
  const cross = Math.fround(Math.fround(ax * by) - Math.fround(ay * bx));
  return cross > 0;
}

// [LAW:one-source-of-truth] Reuse clipToTriangle's canonical edge orientation
// and snap exact axis-aligned sheet boundary coordinates so u = 0 / v = 0
// anchors never miss due to 1-ULP interpolation.
function clipConvexToSheetTriangle(poly: readonly Vec[], tri: Triangle): Vec[] {
  let cur = clipToTriangle(poly, tri);
  if (cur.length < 3) return [];
  const [a, b, c] = tri;
  for (const [p, q] of [
    [a, b],
    [b, c],
    [c, a],
  ] as const) {
    if (p[0] === q[0])
      cur = cur.map(([x, y]) =>
        Math.abs(x - p[0]) <= 1e-9 ? [p[0], y] : [x, y],
      );
    else if (p[1] === q[1])
      cur = cur.map(([x, y]) =>
        Math.abs(y - p[1]) <= 1e-9 ? [x, p[1]] : [x, y],
      );
  }
  const deduped = dedupePolygonLoop(cur, 1e-6);
  return deduped.length >= 3 && polygonSignedArea(deduped) > 1e-6
    ? deduped
    : [];
}

interface RawCellFace {
  readonly triPx: Triangle;
  readonly triUv: Triangle;
  readonly sourceFace: number;
  readonly areaPx: number;
  readonly edges: ReturnType<typeof edgesOf>;
}

// [LAW:one-source-of-truth] Adjacency, cell merges and crack lengths
// all use the same undirected edges, measured once when clipping a face.
function edgesOf([a, b, c]: Triangle) {
  const vertex = ([x, y]: Vec) =>
    `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
  const edge = (p: string, q: string, u: Vec, v: Vec) =>
    p === q
      ? undefined
      : {
          key: p < q ? `${p}:${q}` : `${q}:${p}`,
          lengthPx: Math.hypot(v[0] - u[0], v[1] - u[1]),
        };
  const p = vertex(a),
    q = vertex(b),
    r = vertex(c);
  return [edge(p, q, a, b), edge(q, r, b, c), edge(r, p, c, a)];
}

// Only edges with a single owner contribute to the exposed perimeter.
function perimeterOf(faces: ReadonlyArray<Triangle | RawCellFace>) {
  const lengths = new Map<string, number>();
  for (const face of faces) {
    for (const edge of "edges" in face ? face.edges : edgesOf(face)) {
      if (edge)
        lengths.set(edge.key, lengths.has(edge.key) ? 0 : edge.lengthPx);
    }
  }
  let lengthPx = 0;
  for (const length of lengths.values()) lengthPx += length;
  return lengthPx / pixelsPerMetre;
}

function makeRawFace(
  a: Vec,
  b: Vec,
  c: Vec,
  w: number,
  h: number,
  sourceFace: number,
): RawCellFace | undefined {
  const twice = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (!(twice > 1e-6)) return undefined;
  const triPx: Triangle = [a, b, c];
  if (!isValidFloat32FaceEverywhere(triPx, w, h)) return undefined;
  return {
    triPx,
    triUv: [
      [a[0] / w, a[1] / h],
      [b[0] / w, b[1] / h],
      [c[0] / w, c[1] / h],
    ],
    sourceFace,
    areaPx: 0.5 * twice,
    edges: edgesOf(triPx),
  };
}

// Triangulate a convex clipped loop while keeping every boundary segment as an
// explicit triangle edge (preventing T-junctions when collinear degree-3
// Voronoi vertices lie on a side). Prefer a vertex fan when all n - 2 fan
// triangles are valid so convexFanPolygon builds one ConvexPolygon collider;
// otherwise fan from the strictly interior polygon centroid.
function triangulateClippedLoop(
  loop: readonly Vec[],
  w: number,
  h: number,
  sourceFace: number,
): RawCellFace[] | undefined {
  const n = loop.length;
  for (let r = 0; r < n; r++) {
    const root = loop[r]!;
    const fan: RawCellFace[] = [];
    let allValid = true;
    for (let k = 2; k < n; k++) {
      const v1 = loop[(r + k - 1) % n]!;
      const v2 = loop[(r + k) % n]!;
      const face = makeRawFace(root, v1, v2, w, h, sourceFace);
      if (!face) {
        allValid = false;
        break;
      }
      fan.push(face);
    }
    if (allValid) return fan;
  }

  let sx = 0,
    sy = 0;
  for (const [x, y] of loop) {
    sx += x;
    sy += y;
  }
  const centre: Vec = [sx / n, sy / n];
  const centroidFan: RawCellFace[] = [];
  for (let m = 0; m < n; m++) {
    const v0 = loop[m]!;
    const v1 = loop[(m + 1) % n]!;
    const face = makeRawFace(centre, v0, v1, w, h, sourceFace);
    if (!face) return undefined;
    centroidFan.push(face);
  }
  return centroidFan;
}

function assembleCut(
  uv: Triangle[],
  triangles: Triangle[],
  faces: number[],
): Cut | undefined {
  if (!uv.length) return undefined;
  let uMin = Infinity,
    uMax = -Infinity;
  for (const tri of uv)
    for (const [u] of tri) {
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
    }
  const interval: Vec = [Math.max(0, uMin), Math.min(1, uMax)];
  return interval[1] > interval[0]
    ? { interval, uv, triangles, faces }
    : undefined;
}

function buildCutFromFaces(faces: readonly RawCellFace[]): Cut | undefined {
  return assembleCut(
    faces.map((f) => f.triUv),
    faces.map((f) => f.triPx),
    faces.map((f) => f.sourceFace),
  );
}

// [LAW:one-source-of-truth] A chip can straddle several live ink faces
// after reflow. Intersect its original cells with the current drawing using
// the same clipping and float32 admission as the initial rupture.
export function refitChip(original: Cut, sheet: Bounds): Cut | undefined {
  const [w, h] = sheet.sizePx;
  const live = cut(sheet, [])[0]!;
  const faces: RawCellFace[] = [];
  for (const triangle of original.uv) {
    const projected = triangle.map((p) => pointPx(p, sheet.sizePx));
    for (const [index, face] of live.triangles.entries()) {
      const loop = clipConvexToSheetTriangle(projected, face);
      if (!loop.length) continue;
      const parts = triangulateClippedLoop(loop, w, h, index);
      if (!parts) return;
      faces.push(...parts);
    }
  }
  return buildCutFromFaces(faces);
}

// [LAW:no-silent-failure] Every admitted VoronoiCell already holds everywhere-valid
// float32 triangles, so merging remnant cells preserves 100% of their faces and area.
export function mergeCellsCut(cells: readonly VoronoiCell[]): Cut {
  return assembleCut(
    cells.flatMap((c) => c.cut.uv),
    cells.flatMap((c) => c.cut.triangles),
    cells.flatMap((c) => c.cut.faces),
  )!;
}

// [LAW:decomposition] Only Delaunay edges can bound Voronoi cells. Visit
// each edge once, including hull edges whose opposite half-edge is absent.
function voronoiNeighbors(seeds: Vec[]): number[][] {
  const { triangles, halfedges, hull } = Delaunator.from(seeds);
  const neighbors = seeds.map((): number[] => []);
  const connect = (a: number, b: number) => {
    neighbors[a]!.push(b);
    neighbors[b]!.push(a);
  };
  for (let e = 0; e < triangles.length; e++) {
    if (halfedges[e]! > e) continue;
    connect(triangles[e]!, triangles[e % 3 === 2 ? e - 2 : e + 1]!);
  }
  // Two seeds or collinear seeds have no triangles, just an ordered hull.
  if (!triangles.length)
    for (let i = 1; i < hull.length; i++) connect(hull[i - 1]!, hull[i]!);
  return neighbors;
}

// [LAW:one-source-of-truth] Partition actual fitted triangles (including
// RichJS Powerline joiners) into multi-scale irregular Voronoi cells—combining
// heavy chunk exclusion cores with fine radial epicentre chips—while absorbing
// small boundary cells into longest-shared-edge neighbors.
export function tessellateFootprint(
  key: string,
  shape: Cut,
  sheet: Bounds,
  epicentreUv: Vec,
  grainSize?: number,
): readonly VoronoiCell[] {
  const [w, h] = sheet.sizePx;
  const seed = hashMicrostructure(key, shape, sheet.sizePx);
  const rng = mulberry32(seed);
  const epicentrePx: Vec = [epicentreUv[0] * w, epicentreUv[1] * h];

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  let totalAreaPx = 0;
  const triCumulative: number[] = [];
  for (const tri of shape.triangles) {
    const [a, b, c] = tri;
    const area =
      0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    totalAreaPx += area;
    triCumulative.push(totalAreaPx);
    for (const [x, y] of tri) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const aspect = Math.max(1, spanX / Math.max(4, spanY));
  // [LAW:one-source-of-truth] Seed the actual cut area, including notches.
  // Even a cut smaller than one grain needs two sites to break.
  const grainCount =
    grainSize === undefined
      ? Infinity
      : Math.max(2, Math.ceil(totalAreaPx / (grainSize * pixelsPerMetre) ** 2));
  const targetTotal = Math.min(grainCount, 136, Math.round(52 + 14 * aspect));
  const heavyCount = Math.min(
    targetTotal - 1,
    5,
    Math.max(3, Math.round(2 + 0.45 * aspect)),
  );
  const chunkExclusionPx = Math.min(
    0.44 * spanY,
    Math.max(
      0.28 * spanY,
      Math.sqrt((totalAreaPx * 0.34) / (heavyCount * Math.PI)),
    ),
  );
  const minSeedDistPx = Math.max(0.85, 0.036 * Math.min(spanX, spanY));

  const sampleInside = (): Vec => {
    const target = rng() * totalAreaPx;
    let tIdx = 0,
      end = triCumulative.length - 1;
    while (tIdx < end) {
      const mid = Math.floor((tIdx + end) / 2);
      if (triCumulative[mid]! < target) tIdx = mid + 1;
      else end = mid;
    }
    const [a, b, c] = shape.triangles[tIdx]!;
    let r1 = rng(),
      r2 = rng();
    if (r1 + r2 > 1) {
      r1 = 1 - r1;
      r2 = 1 - r2;
    }
    const r0 = 1 - r1 - r2;
    return [
      r0 * a[0] + r1 * b[0] + r2 * c[0],
      r0 * a[1] + r1 * b[1] + r2 * c[1],
    ];
  };

  const chunks: Vec[] = [];
  const tooClose = (points: Vec[], pt: Vec, limit: number) => {
    for (const p of points) {
      const dx = p[0] - pt[0];
      if (Math.abs(dx) >= limit) continue;
      const dy = p[1] - pt[1];
      if (Math.abs(dy) < limit && Math.hypot(dx, dy) < limit) return true;
    }
    return false;
  };

  // 1. Place heavy chunk seeds away from the impact epicentre with exclusion zones.
  const epiClearance = Math.max(
    chunkExclusionPx * 1.05,
    0.18 * Math.hypot(spanX, spanY),
  );
  for (
    let attempt = 0;
    attempt < 400 && chunks.length < heavyCount;
    attempt++
  ) {
    const relax = Math.max(0.45, 1 - attempt / 450);
    const pt = sampleInside();
    if (
      Math.hypot(pt[0] - epicentrePx[0], pt[1] - epicentrePx[1]) <
      epiClearance * relax
    )
      continue;
    if (tooClose(chunks, pt, chunkExclusionPx * 1.3 * relax)) continue;
    chunks.push(pt);
  }

  // 2. Place fine radial chip seeds concentrated near the impact epicentre,
  // plus distributed seeds outside heavy chunk exclusion cores.
  const seeds = chunks.slice();
  const fineWanted = targetTotal - seeds.length;
  const radialScale = Math.max(spanY * 0.9, 0.32 * spanX);
  // The five or fewer chunks have variable exclusion radii. Fine chips
  // have fixed separation, so only their own bin and eight neighbors matter.
  const stride = Math.floor(spanX / minSeedDistPx) + 3;
  const fineBins = new Map<number, Vec[]>();
  candidates: for (
    let attempt = 0;
    attempt < fineWanted * 24 && seeds.length < targetTotal;
    attempt++
  ) {
    const useRadial = attempt % 2 === 0;
    let pt: Vec;
    if (useRadial) {
      const r = radialScale * (0.03 + 1.15 * rng() ** 1.65);
      const theta = 2 * Math.PI * rng();
      const cand: Vec = [
        epicentrePx[0] + r * Math.cos(theta),
        epicentrePx[1] + r * Math.sin(theta),
      ];
      if (!contains(shape.triangles, cand)) continue;
      pt = cand;
    } else {
      pt = sampleInside();
    }
    const relax =
      attempt > fineWanted * 18 ? 0.42 : attempt > fineWanted * 10 ? 0.68 : 1;
    if (tooClose(chunks, pt, Math.max(minSeedDistPx, chunkExclusionPx * relax)))
      continue;
    const x = Math.floor((pt[0] - minX) / minSeedDistPx);
    const y = Math.floor((pt[1] - minY) / minSeedDistPx);
    const bin = y * stride + x;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const points = fineBins.get(bin + dy * stride + dx);
        if (points && tooClose(points, pt, minSeedDistPx)) continue candidates;
      }
    const points = fineBins.get(bin);
    if (points) points.push(pt);
    else fineBins.set(bin, [pt]);
    seeds.push(pt);
  }

  const boxPoly: readonly Vec[] = [
    [minX - 2, minY - 2],
    [maxX + 2, minY - 2],
    [maxX + 2, maxY + 2],
    [minX - 2, maxY + 2],
  ];

  const triBounds = shape.triangles.map(([a, b, c]) => ({
    minX: Math.min(a[0], b[0], c[0]),
    maxX: Math.max(a[0], b[0], c[0]),
    minY: Math.min(a[1], b[1], c[1]),
    maxY: Math.max(a[1], b[1], c[1]),
  }));

  interface RawGroup {
    readonly faces: RawCellFace[];
    areaPx: number;
    next?: RawGroup;
    tail?: RawGroup;
  }
  const buildVoronoiPartition = (
    activeSeeds: Vec[],
  ): RawGroup[] | undefined => {
    if (activeSeeds.length < 2) return undefined;
    const neighbors = voronoiNeighbors(activeSeeds);
    const rawGroups: RawGroup[] = [];
    const distances = new Float64Array(activeSeeds.length);
    const byDistance = (a: number, b: number) =>
      distances[a]! - distances[b]! || a - b;
    const norms = activeSeeds.map(([x, y]) => x * x + y * y);
    for (let i = 0; i < activeSeeds.length; i++) {
      const si = activeSeeds[i]!;
      const siNormSq = norms[i]!;
      const adjacent = neighbors[i]!;
      // Delaunator can skip nearly coincident sites. Retry the partition
      // instead of assigning a duplicate site the entire sheet.
      if (!adjacent.length) return undefined;
      for (const j of adjacent) {
        const sj = activeSeeds[j]!;
        const dx = sj[0] - si[0];
        const dy = sj[1] - si[1];
        distances[j] = dx * dx + dy * dy;
      }

      let poly: Vec[] = [...boxPoly];
      for (const j of adjacent.sort(byDistance)) {
        const sj = activeSeeds[j]!;
        const nx = sj[0] - si[0];
        const ny = sj[1] - si[1];
        const offset = 0.5 * (norms[j]! - siNormSq);
        poly = dedupePolygonLoop(clipHalfPlane(poly, nx, ny, offset), 1e-6);
        if (poly.length < 3) return undefined;
      }

      let pMinX = Infinity,
        pMaxX = -Infinity,
        pMinY = Infinity,
        pMaxY = -Infinity;
      for (const [x, y] of poly) {
        if (x < pMinX) pMinX = x;
        if (x > pMaxX) pMaxX = x;
        if (y < pMinY) pMinY = y;
        if (y > pMaxY) pMaxY = y;
      }

      const cellFaces: RawCellFace[] = [];
      for (let t = 0; t < shape.triangles.length; t++) {
        const tb = triBounds[t]!;
        if (
          pMaxX < tb.minX - 1e-5 ||
          pMinX > tb.maxX + 1e-5 ||
          pMaxY < tb.minY - 1e-5 ||
          pMinY > tb.maxY + 1e-5
        )
          continue;
        const clipped = clipConvexToSheetTriangle(poly, shape.triangles[t]!);
        if (clipped.length < 3) continue;
        const sourceFace = shape.faces[t] ?? t;
        const triangulated = triangulateClippedLoop(clipped, w, h, sourceFace);
        if (!triangulated) return undefined;
        cellFaces.push(...triangulated);
      }
      if (!cellFaces.length) return undefined;

      // Split non-convex clipped faces (e.g. across a Powerline notch jaw) into
      // edge-connected triangle components.
      if (cellFaces.length === 1) {
        rawGroups.push({
          faces: cellFaces,
          areaPx: cellFaces[0]!.areaPx,
        });
        continue;
      }
      const edgeOwners = new Map<string, number[]>();
      for (let fIdx = 0; fIdx < cellFaces.length; fIdx++) {
        for (const ek of cellFaces[fIdx]!.edges) {
          if (!ek) continue;
          const list = edgeOwners.get(ek.key);
          if (list) list.push(fIdx);
          else edgeOwners.set(ek.key, [fIdx]);
        }
      }
      const seen = new Uint8Array(cellFaces.length);
      for (let root = 0; root < cellFaces.length; root++) {
        if (seen[root]) continue;
        seen[root] = 1;
        const queue = [root];
        const comp: RawCellFace[] = [];
        let areaSum = 0;
        while (queue.length) {
          const cur = queue.pop()!;
          const cf = cellFaces[cur]!;
          comp.push(cf);
          areaSum += cf.areaPx;
          for (const ek of cf.edges) {
            if (!ek) continue;
            for (const nb of edgeOwners.get(ek.key)!)
              if (!seen[nb]) {
                seen[nb] = 1;
                queue.push(nb);
              }
          }
        }
        rawGroups.push({ faces: comp, areaPx: areaSum });
      }
    }
    return rawGroups;
  };

  // If a bisector happened to graze a sheet triangle corner within < 1e-6 px
  // producing a sub-float32 sliver, jitter non-heavy seeds (then all seeds, or
  // fall back to axis-aligned bisection through epicentrePx) so an overloaded
  // sheet never silently suppresses rupture.
  let rawGroups = buildVoronoiPartition(seeds);
  for (let retry = 0; !rawGroups && retry < 8; retry++) {
    const jittered = seeds.map((pt, i) => {
      if (i < chunks.length && retry < 4) return pt;
      const cand: Vec = [
        pt[0] + (rng() - 0.5) * 0.2,
        pt[1] + (rng() - 0.5) * 0.2,
      ];
      return contains(shape.triangles, cand) ? cand : pt;
    });
    rawGroups = buildVoronoiPartition(jittered);
  }
  if (!rawGroups) {
    const horizontal = spanX >= spanY;
    const midCoord = horizontal ? (minX + maxX) / 2 : (minY + maxY) / 2;
    const delta = 0.25 * (horizontal ? spanX : spanY);
    const pairSeeds: Vec[] = horizontal
      ? [
          [midCoord - delta, (minY + maxY) / 2],
          [midCoord + delta, (minY + maxY) / 2],
        ]
      : [
          [(minX + maxX) / 2, midCoord - delta],
          [(minX + maxX) / 2, midCoord + delta],
        ];
    rawGroups = buildVoronoiPartition(pairSeeds);
  }
  // [LAW:no-silent-failure] Refuse unresolvable float32 geometry loudly rather
  // than silently leaving overloaded material intact.
  if (!rawGroups || rawGroups.length < 2)
    throw new MotionError(
      `Cannot partition fracture footprint for ${key} within float32 precision`,
    );

  // Compute shared-edge adjacency once and absorb small boundary cells (< 1.2 px²)
  // into longest-shared-edge neighbors while maintaining edge lengths in place.
  const minCellAreaPx = Math.max(1.2, totalAreaPx * 0.0008);
  const shared = rawGroups.map(() => new Map<number, number>());
  const edgeMap = new Map<string, { groupIdx: number; lengthPx: number }>();
  for (let g = 0; g < rawGroups.length; g++) {
    for (const f of rawGroups[g]!.faces) {
      for (const edge of f.edges) {
        if (!edge) continue;
        const { key, lengthPx } = edge;
        // A non-overlapping sheet has at most two owners of a full edge.
        const first = edgeMap.get(key);
        if (!first) {
          edgeMap.set(key, { groupIdx: g, lengthPx });
          continue;
        }
        edgeMap.delete(key);
        const other = first.groupIdx;
        if (other === g) continue;
        const len = 0.5 * (first.lengthPx + lengthPx);
        const total = (shared[g]!.get(other) ?? 0) + len;
        shared[g]!.set(other, total);
        shared[other]!.set(g, total);
      }
    }
  }

  const activeGroups: Array<RawGroup | null> = rawGroups.slice();
  let remainingCount = activeGroups.length;
  const groupCentroid = (grp: RawGroup): Vec => {
    let sx = 0,
      sy = 0,
      sa = 0;
    for (const f of grp.faces) {
      const [a, b, c] = f.triPx;
      sx += f.areaPx * ((a[0] + b[0] + c[0]) / 3);
      sy += f.areaPx * ((a[1] + b[1] + c[1]) / 3);
      sa += f.areaPx;
    }
    return sa > 0 ? [sx / sa, sy / sa] : [epicentrePx[0], epicentrePx[1]];
  };

  for (let g = 0; g < activeGroups.length && remainingCount > 2; g++) {
    const grp = activeGroups[g];
    if (!grp || grp.areaPx >= minCellAreaPx) continue;

    let bestTarget = -1,
      bestShared = -1;
    for (const [nb, len] of shared[g]!)
      if (len > bestShared) {
        bestShared = len;
        bestTarget = nb;
      }
    // Never glue a disconnected island across empty space.
    if (bestTarget < 0) continue;
    const dst = activeGroups[bestTarget]!;
    // Splice whole batches in target-first order. A chain of merges
    // neither recopies earlier faces nor changes their order.
    (dst.tail ?? dst).next = grp;
    dst.tail = grp.tail ?? grp;
    dst.areaPx += grp.areaPx;
    for (const [nb, len] of shared[g]!) {
      shared[nb]!.delete(g);
      if (nb !== bestTarget) {
        const total = (shared[bestTarget]!.get(nb) ?? 0) + len;
        shared[bestTarget]!.set(nb, total);
        shared[nb]!.set(bestTarget, total);
      }
    }
    shared[g]!.clear();
    activeGroups[g] = null;
    remainingCount--;
  }

  const accepted: Array<{
    readonly oldIdx: number;
    readonly grp: RawGroup;
    readonly cellCut: Cut;
  }> = [];
  const oldToFinalId = new Map<number, number>();
  for (let idx = 0; idx < activeGroups.length; idx++) {
    const grp = activeGroups[idx];
    if (!grp) continue;
    for (let batch = grp.next; batch; batch = batch.next)
      for (const face of batch.faces) grp.faces.push(face);
    const cellCut = buildCutFromFaces(grp.faces);
    if (!cellCut)
      throw new MotionError(`Cannot represent fracture cell for ${key}`);
    oldToFinalId.set(idx, accepted.length);
    accepted.push({ oldIdx: idx, grp, cellCut });
  }

  const cells: VoronoiCell[] = accepted.map(({ oldIdx, grp, cellCut }, id) => {
    const pxCentroid = groupCentroid(grp);
    const boundaries: Array<{ neighbor: number; lengthPx: number }> = [];
    for (const [nbOld, len] of shared[oldIdx]!) {
      const nbFinal = oldToFinalId.get(nbOld);
      if (nbFinal !== undefined)
        boundaries.push({ neighbor: nbFinal, lengthPx: len });
    }
    boundaries.sort((a, b) => a.neighbor - b.neighbor);
    return {
      id,
      cut: cellCut,
      area: cutArea(cellCut),
      perimeter: perimeterOf(grp.faces),
      uvCentroid: [
        Math.max(0, Math.min(1, pxCentroid[0] / w)),
        Math.max(0, Math.min(1, pxCentroid[1] / h)),
      ],
      pxCentroid,
      epicentreDist:
        Math.hypot(
          pxCentroid[0] - epicentrePx[0],
          pxCentroid[1] - epicentrePx[1],
        ) / pixelsPerMetre,
      boundaries,
    };
  });

  return cells;
}

// [LAW:one-source-of-truth] A fork and its live strip share the same
// undeformed sheet. Only cuts depend solely on that sheet and the strike
// location. Stress, work, poses and the advancing front always belong to
// the current solver. Bound storage even for a continuous stream of hits.
export class FractureGeometry {
  private readonly patterns: Array<{
    key: string;
    u: number;
    v: number;
    pattern: ReturnType<typeof rupturePattern>;
  }> = [];

  constructor(
    private readonly shape: Cut,
    private readonly sheet: Bounds,
    private readonly grainSize?: number,
  ) {}

  at(key: string, uv: Vec) {
    const [u, v] = uv;
    const hit = this.patterns.find(
      (p) => p.key === key && p.u === u && p.v === v,
    );
    if (hit) return hit.pattern;
    const gaugeM = Math.max(
      1e-4,
      Math.min(...this.sheet.sizePx) / pixelsPerMetre,
    );
    const pattern = rupturePattern(
      tessellateFootprint(key, this.shape, this.sheet, uv, this.grainSize),
      gaugeM,
      this.shape,
    );
    if (this.patterns.length === 2) this.patterns.shift();
    this.patterns.push({ key, u, v, pattern });
    return pattern;
  }
}

function rupturePattern(
  cells: readonly VoronoiCell[],
  gaugeM: number,
  shape: Cut,
) {
  if (cells.length < 2) return;
  const sortedDists = cells.map((c) => c.epicentreDist).sort((a, b) => a - b);
  const minCoreCount = Math.min(
    cells.length,
    Math.max(4, Math.round(cells.length * 0.12)),
  );
  const coreRadius = Math.max(
    // A central hit must be able to break across the full strip.
    0.58 * gaugeM,
    sortedDists[minCoreCount - 1]! + 1e-6,
  );

  const parentPerimeter = perimeterOf(shape.triangles);
  const reached = cells.filter((c) => c.epicentreDist <= coreRadius);
  const initial = partitionByReachedSet(
    cells,
    parentPerimeter,
    new Set(reached.map((c) => c.id)),
  );
  return { coreRadius, parentPerimeter, initial, cells };
}

function crackSpeed(
  peakStress: number,
  arealDensity: number,
  { modulus, depth: h }: Elasticity,
) {
  const waveSpeed = Math.sqrt((modulus * h) / Math.max(1e-6, arealDensity));
  const rawCrackSpeed =
    0.38 * Math.sqrt((peakStress * h) / Math.max(1e-6, arealDensity));
  return Math.max(
    0.45,
    Math.min(Math.max(1.1, 0.48 * waveSpeed), rawCrackSpeed),
  );
}

// Opposing jaws load a brittle cut through its thickness. Their impulses
// cancel. Integrating the linear stress-strain law gives the available
// compression work. The ordinary split still has to pay for every crack.
export function compress<
  R extends SpawnedRigidHandle & { cut: Cut; measured: Bounds },
>(
  key: string,
  rigid: R,
  { pressure, grainSize }: Press,
  elastic: Elasticity,
  fracture: FractureSettings,
) {
  if (pressure < fracture.strength) return;
  const { cut, measured, mass, area } = rigid;
  const [w, h] = measured.sizePx;
  const uv: Vec = [rigid.pivotPx[0] / w, rigid.pivotPx[1] / h];
  const pattern = new FractureGeometry(cut, measured, grainSize).at(key, uv);
  if (!pattern) return;
  const work = (pressure ** 2 * area * elastic.depth) / (2 * elastic.modulus);
  return {
    carrier: {
      kind: "remnant",
      epicentrePx: rigid.pivotPx,
      remnant: {
        state: "propagating",
        rigid,
        perimeter: pattern.parentPerimeter,
        cells: pattern.cells,
        storedElastic: work,
      },
    } satisfies SplitCarrier<R>,
    coreRadius: pattern.coreRadius,
    frontSpeed: crackSpeed(pressure, mass / area, elastic),
    work,
  };
}

interface InitiationCandidate {
  readonly kind: "elastic";
  readonly strip: Elastic;
  readonly kin: ReturnType<Elastic["fractureState"]>["kin"];
  readonly at: ReturnType<Elastic["fractureState"]>["at"];
  readonly elasticEnergy: number;
  readonly epicentrePx: Vec;
  readonly originWorld: Vec;
  readonly frontSpeed: number;
  readonly coreRadius: number;
  readonly pattern: NonNullable<ReturnType<typeof rupturePattern>>;
  readonly tickets: readonly ContactLossTicket[];
}

// [LAW:single-enforcer] Evaluate local effective stress (corotational strain,
// mesh-independent strike plug shock, and solved boundary contact traction).
// The split uses this same sample to check available work before spawning.
export function evaluateInitiation(
  key: string,
  part: Elastic,
  elasticLaw: Elasticity,
  fractureLaw: FractureSettings,
  strike?: StrikeStimulus,
  contactTickets: readonly ContactLossTicket[] = [],
): InitiationCandidate | undefined {
  const { admittedSheet: sheet } = part;
  const { cells, kin, at } = part.fractureState();
  if (!cells.length) return undefined;
  const area = part.area;
  const arealDensity = area > 0 ? part.mass / area : 1;
  const h = elasticLaw.depth;
  const modulus = elasticLaw.modulus;
  const [widthM, heightM] = part.lattice.size;
  const gaugeM = Math.max(1e-4, Math.min(widthM, heightM));
  // Mesh-independent continuum plug impedance Z = sqrt(E * rho_2d / h).
  const impedance = Math.sqrt((modulus * arealDensity) / h);
  const plugMass = Math.min(part.mass, arealDensity * gaugeM * gaugeM);

  const cellStress = new Float64Array(cells.length);
  let totalElastic = 0;
  let bestCell = 0;
  let peakStress = 0;

  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!;
    totalElastic += c.elasticEnergy;
    cellStress[i] = c.strainStress;
    if (c.strainStress > peakStress) {
      peakStress = c.strainStress;
      bestCell = i;
    }
  }

  let bestUv: Vec = cells[bestCell]!.uvCentroid;
  let bestWorld: Vec = cells[bestCell]!.worldCentroid;
  const addPulse = (origin: Vec, amplitude: number, tieBreak: boolean) => {
    for (let i = 0; i < cells.length; i++) {
      const wc = cells[i]!.worldCentroid;
      const s =
        cellStress[i]! +
        amplitude *
          Math.exp(-Math.hypot(wc[0] - origin[0], wc[1] - origin[1]) / gaugeM);
      cellStress[i] = s;
      if (tieBreak ? s >= peakStress : s > peakStress) {
        peakStress = s;
        bestCell = i;
        bestUv = cells[i]!.uvCentroid;
        bestWorld = wc;
      }
    }
  };

  if (strike) {
    const jMag = Math.hypot(strike.impulse[0], strike.impulse[1]);
    if (jMag > 0 && plugMass > 0) {
      const face = faceAt(part.lattice.cut.uv, strike.uv);
      const strikeSample = at(face, strike.uv);
      addPulse(strikeSample.world, impedance * (jMag / plugMass), true);
      if (cellStress[face]! >= fractureLaw.strength) {
        bestUv = strike.uv;
        bestWorld = strikeSample.world;
      }
    }
  }

  const touchingTickets: ContactLossTicket[] = [];
  let claimableContactLoss = 0;
  for (const ticket of contactTickets) {
    const isA = ticket.partA === part.partId;
    const isB = ticket.partB === part.partId;
    if (!isA && !isB) continue;
    touchingTickets.push(ticket);
    claimableContactLoss += ticket.budget.remaining;

    const edgeInfo = part.lattice.boundaryEdge(
      isA ? ticket.edgeA : ticket.edgeB,
    );
    const jMag = Math.hypot(ticket.normalImpulse, ticket.tangentImpulse);
    const patchLen = Math.max(edgeInfo?.length ?? 0, 0.25 * gaugeM);
    const tractionStress = jMag / ticket.duration / (patchLen * h);
    const shockStress = plugMass > 0 ? impedance * (jMag / plugMass) : 0;
    addPulse(ticket.point, Math.max(tractionStress, shockStress), false);
  }

  if (peakStress < fractureLaw.strength) return undefined;

  const availableWork =
    totalElastic + kin.internalKineticEnergy + claimableContactLoss;
  if (!(availableWork > 0)) return undefined;

  const pattern = part.fractureGeometry.at(key, bestUv);
  if (!pattern) return undefined;

  const frontSpeed = crackSpeed(peakStress, arealDensity, elasticLaw);

  return {
    kind: "elastic",
    strip: part,
    kin,
    at,
    elasticEnergy: totalElastic,
    epicentrePx: [bestUv[0] * sheet.sizePx[0], bestUv[1] * sheet.sizePx[1]],
    originWorld: bestWorld,
    frontSpeed,
    coreRadius: pattern.coreRadius,
    pattern,
    tickets: touchingTickets,
  };
}

// [LAW:decomposition] An energy probe needs only the boundary. Assemble
// faces once on acceptance, including when forks reuse the initial split.
class RemnantGroup {
  private merged?: Cut;

  constructor(
    readonly cells: readonly VoronoiCell[],
    readonly perimeter: number,
  ) {}

  get cut() {
    return (this.merged ??= mergeCellsCut(this.cells));
  }
}

interface Partition {
  readonly detached: readonly VoronoiCell[];
  readonly remnantGroups: readonly RemnantGroup[];
  readonly crackLength: number;
}

export function partitionByReachedSet(
  allCells: readonly VoronoiCell[],
  parentPerimeter: number,
  reachedIds: ReadonlySet<number>,
): Partition {
  const detached: VoronoiCell[] = [];
  const unreached = new Map<number, VoronoiCell>();
  for (const c of allCells) {
    if (reachedIds.has(c.id)) detached.push(c);
    else unreached.set(c.id, c);
  }

  const remnantGroups: RemnantGroup[] = [];
  const visited = new Set<number>();
  for (const seed of unreached.values()) {
    unreached.delete(seed.id);
    visited.clear();
    const queue = [seed];
    const comp: VoronoiCell[] = [];
    let perimeter = 0;
    while (queue.length) {
      const cell = queue.pop()!;
      comp.push(cell);
      perimeter += cell.perimeter;
      visited.add(cell.id);
      for (const { neighbor: id, lengthPx } of cell.boundaries) {
        // Each internal edge appears on both cell perimeters. Its second
        // visit cancels both sides, even for a seam too short to bind cells.
        if (visited.has(id)) {
          perimeter -= (2 * lengthPx) / pixelsPerMetre;
          continue;
        }
        if (lengthPx <= 1e-4) continue;
        const neighbor = unreached.get(id);
        if (neighbor) {
          unreached.delete(id);
          queue.push(neighbor);
        }
      }
    }
    // Single-cell unreached islands have zero remaining internal bonds, so
    // they detach immediately rather than forming a 1-cell remnant.
    if (comp.length === 1) detached.push(comp[0]!);
    else remnantGroups.push(new RemnantGroup(comp, perimeter));
  }

  let childPerimeters = 0;
  for (const d of detached) childPerimeters += d.perimeter;
  for (const group of remnantGroups) childPerimeters += group.perimeter;

  const crackLength = Math.max(0, 0.5 * (childPerimeters - parentPerimeter));
  return { detached, remnantGroups, crackLength };
}

function planFrontPartition<R extends SpawnedRigidHandle>(
  carrier: SplitCarrier<R>,
  frontRadius: number,
  availableWork: number,
  toughness: number,
  depth: number,
) {
  function affordable(partition: Partition, arrested: boolean) {
    const damageEnergy = toughness * depth * partition.crackLength;
    if (
      partition.detached.length + partition.remnantGroups.length >= 2 &&
      damageEnergy + 1e-6 <= availableWork
    ) {
      return { ...partition, damageEnergy, arrested };
    }
    return undefined;
  }
  // Only topology is reusable. The live material and the work available
  // at this instant decide whether the entire initiation is affordable.
  if (carrier.kind === "elastic")
    return affordable(carrier.pattern.initial, false);

  const { cells: allCells, perimeter: parentPerimeter } = carrier.remnant;
  const reachedByFront = allCells.filter((c) => c.epicentreDist <= frontRadius);
  if (!reachedByFront.length) return undefined;
  function plan(reached: readonly VoronoiCell[], arrested: boolean) {
    const ids = new Set(reached.map((c) => c.id));
    return affordable(
      partitionByReachedSet(allCells, parentPerimeter, ids),
      arrested,
    );
  }
  const fullPlan = plan(reachedByFront, false);
  if (fullPlan) return fullPlan;

  // Available work cannot sever the entire front advancement; find the largest
  // epicentre-ordered prefix affordable within the single energy budget and arrest.
  reachedByFront.sort(
    (a, b) => a.epicentreDist - b.epicentreDist || a.id - b.id,
  );
  let lo = 1,
    hi = reachedByFront.length - 1,
    best: ReturnType<typeof plan>;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cand = plan(reachedByFront.slice(0, mid), true);
    if (cand) {
      best = cand;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export interface SplitResult<K, R extends SpawnedRigidHandle> {
  readonly detached: readonly R[];
  readonly remnants: Array<SplitRemnant<R>>;
  readonly fracture: Fracture<K>;
  readonly childPartIds: readonly number[];
  readonly thermalChildren: readonly SplitThermalChild[];
  readonly heatBudget: DissipationBudget;
}

// [LAW:single-enforcer] Execute one progressive fracture split with exact
// conservation of mass, centre of mass, linear momentum, angular momentum, and
// single-budget work partitioned once across damage, separation, and heat.
export function executeSplit<K, R extends SpawnedRigidHandle>(options: {
  readonly key: K;
  readonly time: number;
  readonly frontRadius: number;
  readonly sizePx: Vec;
  readonly remnantStatus: Piece<unknown>["status"];
  readonly elasticLaw: Elasticity;
  readonly fractureLaw: FractureSettings;
  readonly carrier: SplitCarrier<R>;
  readonly contactTickets: readonly ContactLossTicket[];
  readonly spawnRigid: SpawnRigidFn<R>;
}): SplitResult<K, R> | undefined {
  const {
    key,
    time,
    frontRadius,
    sizePx,
    remnantStatus,
    elasticLaw,
    fractureLaw,
    carrier,
    contactTickets,
    spawnRigid,
  } = options;
  const source = sampleCarrier(carrier);
  const {
    partId: parentPartId,
    parentPerimeter,
    mass: mPre,
    centre: xCm,
    momentum: pPre,
    angularMomentumCm: lCmPre,
    totalKineticEnergy: keTotalPre,
    internalKineticEnergy: keInternalPre,
    elasticEnergy: uPre,
    originWorld,
  } = source;

  const matchingTickets: ContactLossTicket[] = [];
  let maxClaimableContact = 0;
  for (const ticket of contactTickets) {
    const avail = ticket.budget.remaining;
    if (!(avail > 0)) continue;
    if (ticket.partA === parentPartId || ticket.partB === parentPartId) {
      matchingTickets.push(ticket);
      maxClaimableContact += avail;
    }
  }

  const maxAvailableWork = uPre + keInternalPre + maxClaimableContact;
  const plan = planFrontPartition(
    carrier,
    frontRadius,
    maxAvailableWork,
    fractureLaw.toughness,
    elasticLaw.depth,
  );
  if (!plan) return undefined;

  interface ChildDescriptor {
    readonly isRemnant: boolean;
    readonly cells: readonly VoronoiCell[];
    readonly cut: Cut;
    readonly area: number;
    readonly perimeter: number;
  }
  const descriptors: ChildDescriptor[] = [];
  for (const cell of plan.detached) {
    descriptors.push({
      isRemnant: false,
      cells: [cell],
      cut: cell.cut,
      area: cell.area,
      perimeter: cell.perimeter,
    });
  }
  for (const { cut, cells, perimeter } of plan.remnantGroups) {
    descriptors.push({
      isRemnant: true,
      cut,
      cells,
      perimeter,
      area: cutArea(cut),
    });
  }
  const count = descriptors.length;
  if (count < 2) return undefined;

  let totalArea = 0;
  let heaviestIdx = 0;
  for (let q = 0; q < count; q++) {
    const a = descriptors[q]!.area;
    totalArea += a;
    if (a > descriptors[heaviestIdx]!.area) heaviestIdx = q;
  }
  const masses = new Float64Array(count);
  let sumOthersMass = 0;
  for (let q = 0; q < count; q++) {
    if (q === heaviestIdx) continue;
    const m = mPre * (descriptors[q]!.area / totalArea);
    masses[q] = m;
    sumOthersMass += m;
  }
  masses[heaviestIdx] = mPre - sumOthersMass;
  if (!(masses[heaviestIdx]! > 0)) return undefined;

  const children: R[] = [];
  const abortSplit = () => {
    for (const ch of children) ch.retire();
  };

  try {
    let rawSumMx = 0,
      rawSumMy = 0;
    for (let q = 0; q < count; q++) {
      const desc = descriptors[q]!;
      const child = spawnRigid(desc.cut, masses[q]!, desc.isRemnant);
      children.push(child);
    }
    const samples = source.sampleChildren(children);
    for (const [q, sample] of samples.entries()) {
      rawSumMx += masses[q]! * sample.centre[0];
      rawSumMy += masses[q]! * sample.centre[1];
    }

    // Align post-split mass-weighted centre of mass with pre-split CoM.
    const shiftX = xCm[0] - rawSumMx / mPre;
    const shiftY = xCm[1] - rawSumMy / mPre;
    const centres: Vec[] = [];
    let cmPostX = 0,
      cmPostY = 0;
    for (let q = 0; q < count; q++) {
      const placed = children[q]!.setCentreAndAngle(
        [samples[q]!.centre[0] + shiftX, samples[q]!.centre[1] + shiftY],
        samples[q]!.angle,
      );
      centres.push(placed);
      cmPostX += masses[q]! * placed[0];
      cmPostY += masses[q]! * placed[1];
    }
    cmPostX /= mPre;
    cmPostY /= mPre;

    const rxArr = new Float64Array(count);
    const ryArr = new Float64Array(count);
    let sysInertia = 0;
    for (let q = 0; q < count; q++) {
      const rx = centres[q]![0] - cmPostX;
      const ry = centres[q]![1] - cmPostY;
      rxArr[q] = rx;
      ryArr[q] = ry;
      sysInertia += children[q]!.inertia + masses[q]! * (rx * rx + ry * ry);
    }

    const vCmX = pPre[0] / mPre;
    const vCmY = pPre[1] / mPre;
    const omegaSys = sysInertia > 0 ? lCmPre / sysInertia : 0;
    const keBase =
      (pPre[0] * pPre[0] + pPre[1] * pPre[1]) / (2 * mPre) +
      (sysInertia > 0 ? (lCmPre * lCmPre) / (2 * sysInertia) : 0);

    const maxTotalEnergy = keTotalPre + uPre + maxClaimableContact;
    if (keBase + plan.damageEnergy + 1e-6 > maxTotalEnergy) {
      abortSplit();
      return undefined;
    }

    let remnantMass = 0;
    for (let q = 0; q < count; q++)
      if (descriptors[q]!.isRemnant) remnantMass += masses[q]!;
    const remnantMassShare = remnantMass / mPre;
    const maxRemnantElastic = Math.max(
      0,
      maxTotalEnergy - keBase - plan.damageEnergy - 1e-6,
    );
    let uAfter =
      !plan.arrested && remnantMass > 0
        ? Math.min(
            (uPre + keInternalPre) * remnantMassShare,
            maxRemnantElastic * 0.8,
          )
        : 0;

    const ownAboveBase = keTotalPre + uPre - keBase - uAfter;
    const neededFromContact = Math.max(
      0,
      plan.damageEnergy + 1e-6 - ownAboveBase,
    );
    const desiredFromContact =
      matchingTickets.length > 0
        ? Math.max(
            neededFromContact,
            Math.min(maxClaimableContact, 0.5 * maxClaimableContact),
          )
        : 0;

    // [LAW:no-ambient-temporal-coupling] Plan contact loss shares without
    // mutating live DissipationBudgets until post-split float32 velocity
    // quantization passes First-Law energy verification.
    const plannedClaims: Array<{
      readonly ticket: ContactLossTicket;
      readonly amount: number;
    }> = [];
    let contactWork = 0;
    let remainingToPlan = desiredFromContact;
    for (const ticket of matchingTickets) {
      if (!(remainingToPlan > 0)) break;
      const avail = ticket.budget.remaining;
      if (!(avail > 0)) continue;
      const amount = Math.min(remainingToPlan, avail);
      plannedClaims.push({ ticket, amount });
      contactWork += amount;
      remainingToPlan -= amount;
    }

    const totalIn = keTotalPre + uPre + contactWork;
    if (keBase + uAfter + plan.damageEnergy + 1e-6 > totalIn) {
      uAfter = Math.max(0, totalIn - keBase - plan.damageEnergy - 1e-6);
    }
    const poolAboveBase = Math.max(0, totalIn - keBase - uAfter);
    const splitBudget = new DissipationBudget(poolAboveBase);
    const damageEnergy = splitBudget.claim(plan.damageEnergy);
    const excessAfterDamage = Math.max(0, poolAboveBase - damageEnergy);

    // Build relative velocity field inheriting local deformation velocity +
    // outward radial/angled spray, then project onto zero net P and zero net L_cm.
    const rng = mulberry32(
      (hashMicrostructure(String(key), descriptors[0]!.cut, sizePx) ^
        Math.imul(parentPartId + 1, 0x85ebca6b)) >>>
        0,
    );
    const meanMass = mPre / count;
    const dvx = new Float64Array(count);
    const dvy = new Float64Array(count);
    const dspin = new Float64Array(count);

    for (let q = 0; q < count; q++) {
      const baseVx = vCmX - omegaSys * ryArr[q]!;
      const baseVy = vCmY + omegaSys * rxArr[q]!;
      const sample = samples[q]!;
      const inhVx = sample.velocity[0] - baseVx;
      const inhVy = sample.velocity[1] - baseVy;
      const inhSpin = sample.spin - omegaSys;

      const ox = centres[q]![0] - originWorld[0];
      const oy = centres[q]![1] - originWorld[1];
      const dir = Math.atan2(oy, ox) + (rng() - 0.5) * 0.9;
      const massRatio = Math.max(0.08, masses[q]! / meanMass);
      const sprayWeight =
        (descriptors[q]!.isRemnant ? 0.25 : 1) / Math.pow(massRatio, 0.35);

      dvx[q] = inhVx + sprayWeight * Math.cos(dir);
      dvy[q] = inhVy + sprayWeight * Math.sin(dir);
      dspin[q] = inhSpin + (rng() - 0.5) * sprayWeight * 16;
    }

    let sumPx = 0,
      sumPy = 0;
    for (let q = 0; q < count; q++) {
      sumPx += masses[q]! * dvx[q]!;
      sumPy += masses[q]! * dvy[q]!;
    }
    const corrVx = sumPx / mPre;
    const corrVy = sumPy / mPre;
    let sumL = 0;
    for (let q = 0; q < count; q++) {
      dvx[q]! -= corrVx;
      dvy[q]! -= corrVy;
      sumL +=
        masses[q]! * (rxArr[q]! * dvy[q]! - ryArr[q]! * dvx[q]!) +
        children[q]!.inertia * dspin[q]!;
    }
    const corrOmega = sysInertia > 0 ? sumL / sysInertia : 0;
    let unitRelKe = 0;
    for (let q = 0; q < count; q++) {
      dvx[q]! -= -corrOmega * ryArr[q]!;
      dvy[q]! -= corrOmega * rxArr[q]!;
      dspin[q]! -= corrOmega;
      unitRelKe +=
        0.5 * masses[q]! * (dvx[q]! * dvx[q]! + dvy[q]! * dvy[q]!) +
        0.5 * children[q]!.inertia * dspin[q]! * dspin[q]!;
    }

    // [LAW:one-source-of-truth] Bound mechanical separation recoil by the
    // constitutive failure strain-energy density (sigma_c^2 / (2 E)) * A * h so
    // localized point-strike particle KE spikes dissipate as hot fragment heat
    // rather than mesh-dependent supersonic shrapnel.
    const severedArea = descriptors.reduce(
      (s, d) => s + (d.isRemnant ? 0.25 * d.area : d.area),
      0,
    );
    const constitutiveRecoilCap =
      0.5 *
      ((fractureLaw.strength * fractureLaw.strength) / elasticLaw.modulus) *
      severedArea *
      elasticLaw.depth;
    const targetSepKe = splitBudget.claim(
      Math.min(0.42 * excessAfterDamage, constitutiveRecoilCap),
    );
    let alpha =
      unitRelKe > 1e-18 && targetSepKe > 0
        ? Math.sqrt(targetSepKe / unitRelKe)
        : 0;

    const applyVelocities = (scaleAlpha: number) => {
      let postPx = 0,
        postPy = 0,
        postL = 0,
        keSum = 0;
      const tally = (q: number, vel: Vec, sp: number) => {
        const mq = masses[q]!,
          iq = children[q]!.inertia;
        const actual = children[q]!.setKinematics(vel, sp);
        postPx += mq * actual.velocity[0];
        postPy += mq * actual.velocity[1];
        postL +=
          mq *
            (rxArr[q]! * actual.velocity[1] - ryArr[q]! * actual.velocity[0]) +
          iq * actual.spin;
        keSum += children[q]!.kineticEnergy;
      };
      for (let q = 0; q < count; q++) {
        if (q === heaviestIdx) continue;
        tally(
          q,
          [
            vCmX - omegaSys * ryArr[q]! + scaleAlpha * dvx[q]!,
            vCmY + omegaSys * rxArr[q]! + scaleAlpha * dvy[q]!,
          ],
          omegaSys + scaleAlpha * dspin[q]!,
        );
      }
      const mStar = masses[heaviestIdx]!,
        iStar = children[heaviestIdx]!.inertia;
      const vxStar = (pPre[0] - postPx) / mStar;
      const vyStar = (pPre[1] - postPy) / mStar;
      const spStar =
        iStar > 0
          ? (lCmPre -
              postL -
              mStar *
                (rxArr[heaviestIdx]! * vyStar - ryArr[heaviestIdx]! * vxStar)) /
            iStar
          : 0;
      tally(heaviestIdx, [vxStar, vyStar], spStar);
      return {
        momentum: [postPx, postPy] as Vec,
        angularMomentum: postL,
        energy: keSum,
      };
    };

    let postKin = applyVelocities(alpha);
    if (postKin.energy + uAfter + damageEnergy > totalIn && alpha > 0) {
      alpha *= 0.85;
      postKin = applyVelocities(alpha);
      if (postKin.energy + uAfter + damageEnergy > totalIn) {
        postKin = applyVelocities(0);
      }
    }
    if (postKin.energy + uAfter + damageEnergy > totalIn && uAfter > 0) {
      uAfter = Math.max(0, totalIn - postKin.energy - damageEnergy);
    }
    if (postKin.energy + uAfter + damageEnergy > totalIn) {
      abortSplit();
      return undefined;
    }

    for (const { ticket, amount } of plannedClaims) {
      ticket.budget.claim(amount);
    }
    splitBudget.claim();
    const heat = Math.max(
      0,
      totalIn - (postKin.energy + uAfter + damageEnergy),
    );
    const separationEnergy = Math.max(0, postKin.energy - keBase);

    const detachedOut: R[] = [];
    const remnantsOut: Array<SplitRemnant<R>> = [];
    const thermalChildren: SplitThermalChild[] = [];
    const childPartIds: number[] = [];

    for (let q = 0; q < count; q++) {
      const desc = descriptors[q]!;
      const ch = children[q]!;
      childPartIds.push(ch.partId);
      if (desc.isRemnant) {
        remnantsOut.push(
          plan.arrested
            ? { state: "anchored", rigid: ch }
            : {
                state: "propagating",
                rigid: ch,
                cells: desc.cells,
                perimeter: desc.perimeter,
                storedElastic:
                  uAfter * (remnantMass > 0 ? masses[q]! / remnantMass : 0),
              },
        );
      } else {
        detachedOut.push(ch);
      }
      thermalChildren.push({
        partId: ch.partId,
        status: desc.isRemnant ? remnantStatus : "detached",
        interval: ch.interval,
        mass: ch.mass,
        area: ch.area,
        heatWeight: desc.isRemnant
          ? Math.max(
              0.05 * desc.perimeter,
              desc.perimeter - 0.5 * parentPerimeter,
            )
          : desc.perimeter,
      });
    }

    return {
      detached: detachedOut,
      remnants: remnantsOut,
      fracture: {
        key,
        time,
        origin: originWorld,
        crackLength: plan.crackLength,
        detachedCount: detachedOut.length,
        remnantCount: remnantsOut.length,
        before: {
          mass: mPre,
          momentum: pPre,
          angularMomentum: lCmPre,
          energy: keTotalPre,
          elasticEnergy: uPre,
        } satisfies FractureState,
        after: {
          mass: mPre,
          momentum: postKin.momentum,
          angularMomentum: postKin.angularMomentum,
          energy: postKin.energy,
          elasticEnergy: uAfter,
        } satisfies FractureState,
        contactWork,
        damageEnergy,
        heat,
        separationEnergy,
      },
      childPartIds,
      thermalChildren,
      heatBudget: new DissipationBudget(heat),
    };
  } catch (error) {
    abortSplit();
    throw error;
  }
}

// [LAW:one-source-of-truth] Derive active remnant wave strain from each
// remnant's live storedElastic, footprint area, and 2D modulus * depth rather
// than freezing pre-rupture epicentre peak strain onto rigid carriers.
export function remnantDeformation<K, R extends SpawnedRigidHandle>(
  key: K,
  remnants: ReadonlyArray<{
    readonly rigid: R;
    readonly storedElastic: number;
  }>,
  modulusDepth: number,
  maxStrainLimit: number,
): Deformation<K> | undefined {
  let energy = 0;
  let ke = 0;
  let strain = 0;
  for (const rem of remnants) {
    if (!(rem.storedElastic > 0)) continue;
    energy += rem.storedElastic;
    const denom = modulusDepth * rem.rigid.area;
    const localStrain =
      denom > 0 ? Math.sqrt((2 * rem.storedElastic) / denom) : 0;
    if (localStrain > strain) strain = localStrain;
    ke += rem.rigid.kineticEnergy;
  }
  if (!(energy > 0)) return undefined;
  return {
    key,
    strain,
    withinLimit: strain <= maxStrainLimit,
    energy,
    kineticEnergy: ke,
  };
}
