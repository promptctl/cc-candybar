import {
  Ball,
  ColliderDesc,
  CompoundFlags,
  ConvexPolygon,
  SolverFlags,
  type Collider,
  type PhysicsHooks,
  type RigidBody,
  type SoftBody,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import {
  active as isSiteActive,
  ContactPose,
  Contacts,
  type ContactSite,
} from "./contacts.js";
import {
  MotionError,
  type Contact,
  type SurfaceContact,
  type Vec,
} from "./contract.js";
import { coordinates, type Bounds, type Cut } from "./geometry.js";
import { hasAttachment } from "./joints.js";
import type { ContactSurface } from "./values.js";

export interface SavedSolid {
  readonly retuned: boolean;
}

export interface Solid {
  capture(): SavedSolid;
  update(properties: ContactSurface): void;
  wakeNeighbors(): void;
  invalidate(): void;
  repositioned(): void;
  remove(): void;
}

interface MovingSurface {
  readonly radius: number;
  wake(): void;
}

// [LAW:types-are-the-program] Couple rigid (body + collider) vs deformable
// (soft) targets in the signature so callers cannot mismatch rootBody and soft.
export type SolidTarget =
  | {
      readonly kind: "rigid";
      readonly body: RigidBody;
      readonly collider: Collider;
    }
  | { readonly kind: "soft"; readonly soft: SoftBody };

type Site<K> = ContactSite<K> & { readonly surface: MovingSurface };
type RigidSite<K> = Extract<Site<K>, { readonly kind: "rigid" }>;

interface SweepBox {
  readonly handle: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

// [LAW:one-source-of-truth] Use the same non-overlapping faces as the
// drawing. A completely tiled rectangle has an exact primitive in Rapier.
// A notch, a cut or disjoint runs must retain their uncovered space.
function tiledBox(triangles: Cut["triangles"], at: (point: Vec) => Vector) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  let twiceArea = 0;
  for (const face of triangles) {
    const [a, b, c] = face;
    twiceArea += (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (const point of face) {
      const [x, y] = point;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (twiceArea !== 2 * (maxX - minX) * (maxY - minY)) return;
  return [at([minX, minY]), at([maxX, maxY])] as const;
}

// [LAW:single-enforcer] Validate positive float32 spoke area and strict
// perimeter convexity in one place before trusting vertices to Rapier's
// skipConvexHullComputation path.
function tryPolygon(pts: Float32Array): ConvexPolygon | undefined {
  const n = pts.length >> 1;
  if (n < 3) return undefined;
  const x0 = pts[0]!,
    y0 = pts[1]!;
  let twice = 0;
  for (let i = 2; i + 3 < pts.length; i += 2) {
    const ax = Math.fround(pts[i]! - x0),
      ay = Math.fround(pts[i + 1]! - y0);
    const bx = Math.fround(pts[i + 2]! - x0),
      by = Math.fround(pts[i + 3]! - y0);
    const cross = Math.fround(Math.fround(ax * by) - Math.fround(ay * bx));
    if (!(cross > 0)) return undefined;
    twice += cross;
  }
  if (!(Math.fround(twice) > 0)) return undefined;
  if (n > 3) {
    for (let i = 0; i < n; i++) {
      const prev = (i + n - 1) % n;
      const next = (i + 1) % n;
      const ax = Math.fround(pts[2 * i]! - pts[2 * prev]!);
      const ay = Math.fround(pts[2 * i + 1]! - pts[2 * prev + 1]!);
      const bx = Math.fround(pts[2 * next]! - pts[2 * i]!);
      const by = Math.fround(pts[2 * next + 1]! - pts[2 * i + 1]!);
      const turn = Math.fround(Math.fround(ax * by) - Math.fround(ay * bx));
      if (!(turn > 0)) return undefined;
    }
  }
  return new ConvexPolygon(pts, true);
}

function polygon(pts: Float32Array): ConvexPolygon {
  const poly = tryPolygon(pts);
  if (!poly) throw new MotionError("Cannot resolve a material face");
  return poly;
}

// [LAW:one-source-of-truth] Collapse a strictly convex triangle fan into one
// native Parry ConvexPolygon when valid, falling back to compound otherwise.
function convexFanPolygon(
  triangles: Cut["triangles"],
  at: (point: Vec) => Vector,
): ConvexPolygon | undefined {
  if (triangles.length < 2) return undefined;
  const first = triangles[0]!;
  const root = first[0];
  const ring: Vec[] = [root, first[1], first[2]];
  for (let i = 1; i < triangles.length; i++) {
    const [a, b, c] = triangles[i]!;
    const prev = ring.at(-1)!;
    if (a[0] !== root[0] || a[1] !== root[1]) return undefined;
    if (b[0] !== prev[0] || b[1] !== prev[1]) return undefined;
    ring.push(c);
  }
  const n = ring.length;
  const pts = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const p = at(ring[i]!);
    pts[2 * i] = Math.fround(p.x);
    pts[2 * i + 1] = Math.fround(p.y);
  }
  return tryPolygon(pts);
}

export function footprint(
  { triangles, interval }: Cut,
  { sizePx }: Bounds,
): ColliderDesc {
  const at = (p: Vec) => {
    const [x, y] = coordinates(p, sizePx, interval);
    return { x, y };
  };
  const pointsOf = (pts: readonly Vec[]) =>
    new Float32Array(
      pts.flatMap((p) => {
        const { x, y } = at(p);
        return [x, y];
      }),
    );
  const box = tiledBox(triangles, at);
  if (box) {
    const [a, b] = box;
    const hx = (b.x - a.x) / 2,
      hy = (b.y - a.y) / 2;
    if (!(Math.fround(hx) > 0 && Math.fround(hy) > 0))
      throw new MotionError("Cannot resolve a material face");
    return ColliderDesc.cuboid(hx, hy).setTranslation(
      (a.x + b.x) / 2,
      (a.y + b.y) / 2,
    );
  }

  // A single triangle is already convex, so it needs neither a compound
  // wrapper nor full-vertex support projection.
  if (triangles.length === 1)
    return new ColliderDesc(polygon(pointsOf(triangles[0]!)));

  const fan = convexFanPolygon(triangles, at);
  if (fan) return new ColliderDesc(fan);

  // Remove the internal diagonals of rectangular spans too. Across a small
  // gap Rapier can otherwise use a diagonal as a speculative contact normal.
  const shapes: ConvexPolygon[] = [];
  for (let i = 0; i < triangles.length; i++) {
    const face = triangles[i]!,
      next = triangles[i + 1];
    const span = next && tiledBox([face, next], at);
    if (span) {
      // Manifold witnesses are local to each child. Use the common
      // collider origin so a contact on a remote span keeps its lever arm.
      const [a, b] = span;
      shapes.push(
        polygon(new Float32Array([a.x, a.y, b.x, a.y, b.x, b.y, a.x, b.y])),
      );
      i++;
    } else {
      shapes.push(polygon(pointsOf(face)));
    }
  }
  return ColliderDesc.compound(
    shapes,
    shapes.map(() => ({ x: 0, y: 0 })),
    shapes.map(() => 0),
    CompoundFlags.FIX_INTERNAL_EDGES,
  );
}

// Known flight can date an impact even if the other body hangs from a
// spring. Keep every body in that sweep. Rapier also solves joint loads
// that arise during a step, including motion from rest. Only those pairs
// need predictive impulses across a gap during a dated interval.
const prediction = 0.02; // Rapier's normal contact horizon, 1.6 mm for an 80 mm control.
export const touchResolution = 2e-6; // Crossing tolerance past Parry's 1e-6 f32 nonlinear bisection stop.
const resolution = touchResolution;
const zero: Vector = { x: 0, y: 0 };

function recordTouching(
  touching: Map<number, Set<number>>,
  i: number,
  j: number,
) {
  const neighbors = touching.get(i) ?? new Set<number>();
  neighbors.add(j);
  touching.set(i, neighbors);
}

function rotate(x: number, y: number, angle: number): Vector {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return { x: c * x - s * y, y: s * x + c * y };
}

// [LAW:one-source-of-truth] Express the parent body's centre of mass in the
// collider's local frame so NonlinearRigidMotion rotates around worldCom.
function localCom(com: Vector, origin: Vector, angle: number): Vector {
  return rotate(com.x - origin.x, com.y - origin.y, -angle);
}

function solveTravel(v0: number, accel: number, factor: number, gap: number) {
  if (accel >= 0) {
    if (v0 < 0)
      return accel > 0
        ? (-v0 + Math.sqrt(v0 * v0 + 4 * factor * accel * gap)) /
            (2 * factor * accel)
        : Infinity;
    const denom = v0 + Math.sqrt(v0 * v0 + 4 * factor * accel * gap);
    return denom > 0 ? (2 * gap) / denom : Infinity;
  }
  if (v0 <= 0) return Infinity;
  const disc = v0 * v0 + 4 * factor * accel * gap;
  return disc >= 0 ? (2 * gap) / (v0 + Math.sqrt(disc)) : Infinity;
}

function flight<K>(
  site: RigidSite<K>,
  attached: boolean,
  gravity: Vector,
  factor: number,
  seconds: number,
) {
  const { body, collider, surface } = site;
  const dynamic = body.isDynamic();
  const moving = isSiteActive(site);
  const constrained = dynamic && attached;
  const com = body.worldCom();
  const origin = collider.translation();
  const angle = collider.rotation();
  // [LAW:dataflow-not-control-flow] Always compute localCom from the collider's
  // live pose so asymmetric and rotated resting bodies share one witness transform.
  const local = localCom(com, origin, angle);
  const radius = surface.radius + resolution;
  const v = moving ? body.linvel() : zero;
  const w = moving ? body.angvel() : 0;
  const force = moving && dynamic ? body.userForce() : zero;
  const mass = moving && dynamic ? body.mass() : 1;
  const gScale = moving && dynamic ? body.gravityScale() : 0;
  const ax = moving && dynamic ? force.x / mass + gravity.x * gScale : 0;
  const ay = moving && dynamic ? force.y / mass + gravity.y * gScale : 0;
  const alpha =
    moving && dynamic ? body.userTorque() / body.principalInertia() : 0;
  const c = factor * seconds;
  const rx = radius + seconds * (Math.abs(v.x) + c * Math.abs(ax));
  const ry = radius + seconds * (Math.abs(v.y) + c * Math.abs(ay));
  return {
    site,
    handle: collider.handle,
    dynamic,
    moving,
    constrained,
    v,
    w,
    ax,
    ay,
    alpha,
    angle,
    local,
    x: com.x,
    y: com.y,
    radius,
    minX: com.x - rx,
    maxX: com.x + rx,
    minY: com.y - ry,
    maxY: com.y + ry,
  };
}

type Flight<K> = ReturnType<typeof flight<K>>;

// [LAW:single-enforcer] Compute witness normal, rotated CoM lever arms, initial
// normal velocity and tangential+linear normal acceleration in one place for
// both Pass-1 acceleration refinement and final step-duration crossing.
function witnessKinematics<K>(
  a: Flight<K>,
  b: Flight<K>,
  hit: { witness1: Vector; witness2: Vector; normal1: Vector },
  wa: number,
  wb: number,
  t: number,
) {
  const thetaA = a.angle + wa * t,
    thetaB = b.angle + wb * t;
  const n = rotate(hit.normal1.x, hit.normal1.y, thetaA);
  const armA = rotate(
    hit.witness1.x - a.local.x,
    hit.witness1.y - a.local.y,
    thetaA,
  );
  const armB = rotate(
    hit.witness2.x - b.local.x,
    hit.witness2.y - b.local.y,
    thetaB,
  );
  const v0n =
    (a.v.x - a.w * armA.y - (b.v.x - b.w * armB.y)) * n.x +
    (a.v.y + a.w * armA.x - (b.v.y + b.w * armB.x)) * n.y;
  const an =
    (a.ax - a.alpha * armA.y - (b.ax - b.alpha * armB.y)) * n.x +
    (a.ay + a.alpha * armA.x - (b.ay + b.alpha * armB.x)) * n.y;
  return { n, armA, armB, v0n, an };
}

// [LAW:one-source-of-truth] Delegate linear, rotational and compound time-of-impact
// geometry directly to Parry's NonlinearRigidMotion via castColliderNonlinear.
function arrival<K>(
  a: Flight<K>,
  b: Flight<K>,
  factor: number,
  substeps: number,
  seconds: number,
  touching?: Map<number, Set<number>>,
) {
  const c = factor * seconds;
  const dvx = a.v.x - b.v.x,
    dvy = a.v.y - b.v.y;
  const dax = a.ax - b.ax,
    day = a.ay - b.ay;
  const extent = a.radius + b.radius;
  if (
    Math.abs(a.x - b.x) >
      extent + seconds * (Math.abs(dvx) + c * Math.abs(dax)) ||
    Math.abs(a.y - b.y) > extent + seconds * (Math.abs(dvy) + c * Math.abs(day))
  )
    return seconds;

  // [LAW:single-enforcer] Classify initial unconstrained contact in one place
  // so parallel, receding and multi-span pairs still compute impulses when
  // constrained prediction is active.
  const initialPair =
    touching && Math.abs(a.x - b.x) <= extent && Math.abs(a.y - b.y) <= extent
      ? a.site.collider.contactCollider(b.site.collider, resolution)
      : undefined;
  if (initialPair && initialPair.distance <= 0 && touching)
    recordTouching(touching, a.site.collider.handle, b.site.collider.handle);
  if (!a.moving && !b.moving) return seconds;

  let va = { x: a.v.x + a.ax * c, y: a.v.y + a.ay * c },
    wa = a.w + a.alpha * c;
  let vb = { x: b.v.x + b.ax * c, y: b.v.y + b.ay * c },
    wb = b.w + b.alpha * c;
  let hit = a.site.collider.castColliderNonlinear(
    a.local,
    va,
    wa,
    b.site.collider,
    b.local,
    vb,
    wb,
    0,
    seconds,
    true,
  );
  if (!hit) return seconds;

  if (hit.time_of_impact === 0) {
    const pair =
      initialPair !== undefined
        ? initialPair
        : a.site.collider.contactCollider(b.site.collider, resolution);
    if (!pair) return seconds;
    const { distance, normal1: n, point1, point2 } = pair;
    // [LAW:one-source-of-truth] Reuse Flight's pre-sampled CoM and rigid
    // velocities rather than re-crossing WASM per candidate pair.
    const armAx = point1.x - a.x,
      armAy = point1.y - a.y;
    const armBx = point2.x - b.x,
      armBy = point2.y - b.y;
    const v0n =
      (a.v.x - a.w * armAy - (b.v.x - b.w * armBy)) * n.x +
      (a.v.y + a.w * armAx - (b.v.y + b.w * armBx)) * n.y;
    if (distance <= 0) {
      if (distance < -resolution) return seconds;
      // A closing impact can launch another body within this same tick.
      return v0n > 0 ? Math.min(seconds, resolution / v0n) : seconds;
    }
    const an =
      (dax - a.alpha * armAy + b.alpha * armBy) * n.x +
      (day + a.alpha * armAx - b.alpha * armBx) * n.y;
    if (v0n * seconds + factor * an * seconds * seconds > 0) {
      return Math.min(
        seconds,
        solveTravel(v0n, an, factor, distance + 0.5 * resolution),
      );
    }
    if (wa === 0 && wb === 0) return seconds;
    hit = a.site.collider.castColliderNonlinear(
      a.local,
      va,
      wa,
      b.site.collider,
      b.local,
      vb,
      wb,
      0,
      seconds,
      false,
    );
    if (!hit || hit.time_of_impact <= 0) return seconds;
  }

  if (dax !== 0 || day !== 0 || a.alpha !== 0 || b.alpha !== 0) {
    const t1 = hit.time_of_impact;
    const k1 = witnessKinematics(a, b, hit, wa, wb, t1);
    const meanVn =
      (va.x - wa * k1.armA.y - (vb.x - wb * k1.armB.y)) * k1.n.x +
      (va.y + wa * k1.armA.x - (vb.y + wb * k1.armB.x)) * k1.n.y;
    const travelN = meanVn * t1;
    const tEst =
      travelN > 0 && k1.an !== 0
        ? solveTravel(k1.v0n, k1.an, factor, travelN)
        : t1;
    const cr = factor * (tEst > 0 && tEst <= seconds ? tEst : t1);
    va = { x: a.v.x + a.ax * cr, y: a.v.y + a.ay * cr };
    wa = a.w + a.alpha * cr;
    vb = { x: b.v.x + b.ax * cr, y: b.v.y + b.ay * cr };
    wb = b.w + b.alpha * cr;
    hit = a.site.collider.castColliderNonlinear(
      a.local,
      va,
      wa,
      b.site.collider,
      b.local,
      vb,
      wb,
      0,
      seconds,
      true,
    );
    if (!hit || hit.time_of_impact <= 0) return seconds;
  }

  const t = hit.time_of_impact;
  const { n, armA, armB, v0n, an } = witnessKinematics(a, b, hit, wa, wb, t);
  const remGap = Math.max(
    0,
    (b.x + vb.x * t + armB.x - (a.x + va.x * t + armA.x)) * n.x +
      (b.y + vb.y * t + armB.y - (a.y + va.y * t + armA.y)) * n.y,
  );
  const closing = v0n + 2 * factor * an * t;
  if (!(closing > 1e-9)) return seconds;
  const rotLag =
    (a.site.surface.radius * Math.abs(wa * t) ** 3 +
      b.site.surface.radius * Math.abs(wb * t) ** 3) /
    (3 * substeps * substeps);
  return Math.min(seconds, t + (remGap + 0.5 * resolution + rotLag) / closing);
}

// [LAW:one-source-of-truth] [LAW:single-enforcer] One 2D AABB sweep-and-prune
// broadphase selects the wider spread axis, breaks sort ties by collider
// handle, and prunes cross-axis misses for both flight impact dating and
// geometric surface contact queries.
function sweepBounds<T extends SweepBox>(
  boxes: T[],
  visit: (a: T, b: T) => void,
) {
  if (boxes.length < 2) return;
  let width = 0,
    height = 0;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const box of boxes) {
    width += (box.maxX - box.minX) / 2;
    height += (box.maxY - box.minY) / 2;
    const cx = (box.minX + box.maxX) / 2,
      cy = (box.minY + box.maxY) / 2;
    if (cx < left) left = cx;
    if (cx > right) right = cx;
    if (cy < top) top = cy;
    if (cy > bottom) bottom = cy;
  }
  const horizontal = (right - left) * height >= (bottom - top) * width;
  const minAxis = horizontal ? "minX" : "minY",
    maxAxis = horizontal ? "maxX" : "maxY";
  const minCross = horizontal ? "minY" : "minX",
    maxCross = horizontal ? "maxY" : "maxX";
  boxes.sort((a, b) => a[minAxis] - b[minAxis] || a.handle - b.handle);
  for (const [i, a] of boxes.entries()) {
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]!;
      if (b[minAxis] > a[maxAxis]) break;
      if (b[minCross] > a[maxCross] || a[minCross] > b[maxCross]) continue;
      visit(a, b);
    }
  }
}

function encounter<K>(
  sites: ReadonlyMap<number, Site<K>>,
  solver: World,
  seconds: number,
) {
  const gravity = solver.gravity;
  const substeps = solver.numSolverIterations;
  const factor = (substeps + 1) / (2 * substeps);
  // [LAW:one-source-of-truth] Query Rapier directly for attached joints or
  // clamps instead of mirroring a held flag through MovingSurface.
  const anyAttachments =
    solver.impulseJoints.len() > 0 || solver.softBodies.len() > 0;
  const constrained = new Set<number>();
  const flights: Array<Flight<K>> = [];
  let hasUnconstrainedDynamic = false;
  let anyRigidMoving = false;
  for (const site of sites.values()) {
    // A deforming surface has no single flight. Its native mesh and
    // particle skin participate in Rapier's predictive contact solve.
    if (site.kind === "soft") {
      constrained.add(site.collider.handle);
      continue;
    }
    const f = flight(
      site,
      anyAttachments && hasAttachment(solver, site.body),
      gravity,
      factor,
      seconds,
    );
    if (f.constrained) constrained.add(site.collider.handle);
    else if (f.dynamic) hasUnconstrainedDynamic = true;
    if (f.moving) anyRigidMoving = true;
    flights.push(f);
  }
  const hasConstrained = constrained.size > 0;
  const touching =
    hasConstrained && hasUnconstrainedDynamic
      ? new Map<number, Set<number>>()
      : undefined;
  let limit = seconds;
  if (anyRigidMoving || touching) {
    sweepBounds(flights, (a, b) => {
      if (!a.dynamic && !b.dynamic) return;
      limit = arrival(
        a,
        b,
        factor,
        substeps,
        limit,
        a.constrained || b.constrained ? undefined : touching,
      );
    });
  }
  // Hooks run inside Rapier's mutable borrow. They can only read the
  // handles prepared above, never call back into the world.
  const hooks: PhysicsHooks | undefined = touching
    ? {
        filterContactPair(a, b) {
          return constrained.has(a) ||
            constrained.has(b) ||
            touching.get(a)?.has(b) ||
            touching.get(b)?.has(a)
            ? SolverFlags.COMPUTE_IMPULSE
            : null;
        },
        filterIntersectionPair: () => true,
      }
    : undefined;
  return { limit, hasConstrained, hooks };
}

export class Solids<K> {
  private readonly sites = new Map<number, Site<K>>();
  private readonly retuned = new Set<RigidSite<K>>();
  private readonly pendingOverlaps: Array<Site<K>> = [];
  private readonly balls = new Map<number, Ball>();
  private geometryVersion = 0;
  readonly contacts: Contacts<K>;

  get poseVersion(): number {
    return this.geometryVersion;
  }

  constructor(
    private readonly solver: World,
    pending?: ReadonlyArray<Contact<K>>,
  ) {
    // Rapier's default tolerances are for metre-scale objects. Here an
    // ordinary 80 px control spans 0.08 m.
    solver.lengthUnit = 0.08;
    this.contacts = new Contacts(solver, pending);
  }

  // [LAW:single-enforcer] One entry point owns Solid attachment, live surface
  // updates and removal for both rigid and elastic pieces.
  expose(
    current: Solid | undefined,
    partId: number,
    key: K,
    target: SolidTarget,
    interval: Vec,
    surface: MovingSurface,
    properties?: ContactSurface | SavedSolid,
  ): Solid | undefined {
    if (!properties) {
      current?.remove();
      return undefined;
    }
    if (current && !("retuned" in properties)) {
      current.update(properties);
      return current;
    }
    current?.remove();
    return this.add(partId, key, target, interval, surface, properties);
  }

  private add(
    partId: number,
    key: K,
    target: SolidTarget,
    interval: Vec,
    surface: MovingSurface,
    properties: ContactSurface | SavedSolid,
  ): Solid {
    const { solver, sites, retuned, pendingOverlaps } = this;
    const collider =
      target.kind === "soft" ? target.soft.meshCollider(0)! : target.collider;
    const base = {
      start: new ContactPose(),
      partId,
      key,
      interval,
      collider,
      surface,
    };
    const site: Site<K> =
      target.kind === "soft"
        ? {
            ...base,
            kind: "soft",
            body: target.soft.rootBody(),
            soft: target.soft,
            skin: collider.contactSkin(),
          }
        : { ...base, kind: "rigid", body: target.body, skin: 0 };
    // Rapier ordinarily wakes affected islands on the next step. An idle
    // host needs the wake before it can even schedule that step.
    // [LAW:no-ambient-temporal-coupling] A disabled collider stays on its
    // body. Until the next step, the old pair still lists it.
    const wakeNeighbor = (other: Collider) => {
      if (other.collisionGroups() !== 0)
        sites.get(other.handle)!.surface.wake();
    };
    const wakeNeighbors = () => solver.contactPairsWith(collider, wakeNeighbor);
    // [LAW:single-enforcer] Both live updates and re-enabling before a step
    // must mark active rigid pairs in `retuned` so cached manifolds refresh.
    const applySurface = (next: ContactSurface) => {
      const reducedGrip = Math.fround(next.friction) < collider.friction();
      collider.setFriction(next.friction);
      collider.setRestitution(next.restitution);
      solver.contactPairsWith(collider, (other) => {
        if (site.kind === "rigid") retuned.add(site);
        // Less static friction can release a settled load. A change
        // in rebound alone supplies no work to a resting pair.
        if (reducedGrip) {
          surface.wake();
          wakeNeighbor(other);
        }
      });
    };
    if ("retuned" in properties) {
      if (properties.retuned && site.kind === "rigid") retuned.add(site);
    } else {
      applySurface(properties);
      collider.setCollisionGroups(0xffffffff);
      pendingOverlaps.push(site);
    }
    sites.set(collider.handle, site);
    this.geometryVersion++;
    const bumpGeometry = () => {
      this.geometryVersion++;
    };
    return {
      capture: () => ({
        retuned: site.kind === "rigid" && retuned.has(site),
      }),
      wakeNeighbors,
      invalidate() {
        site.start.invalidate();
        bumpGeometry();
      },
      repositioned() {
        site.start.invalidate();
        bumpGeometry();
        pendingOverlaps.push(site);
      },
      update: applySurface,
      remove() {
        let paired = false;
        solver.contactPairsWith(collider, (other) => {
          paired = true;
          wakeNeighbor(other);
        });
        if (paired) surface.wake();
        if (site.kind === "rigid") retuned.delete(site);
        sites.delete(collider.handle);
        collider.setCollisionGroups(0);
        bumpGeometry();
      },
    };
  }

  private siteBox(site: Site<K>, margin: number) {
    const { mins, maxs } = site.collider.computeAabb();
    const pad = site.skin + margin;
    return {
      site,
      handle: site.collider.handle,
      minX: mins.x - pad,
      maxX: maxs.x + pad,
      minY: mins.y - pad,
      maxY: maxs.y + pad,
    };
  }

  // [LAW:single-enforcer] [LAW:one-source-of-truth] [LAW:dataflow-not-control-flow]
  // Rigid and deformable colliders share one sweepBounds + Rapier computeAabb /
  // contactCollider pipeline, where Rapier's oriented 2D Polyline query handles
  // solid deformable interiors natively.
  private sweepContacts(
    margin: number,
    allowPair: (a: Site<K>, b: Site<K>) => boolean,
    visit: (
      a: Site<K>,
      b: Site<K>,
      separation: number,
      contact: NonNullable<ReturnType<Collider["contactCollider"]>>,
    ) => void,
  ) {
    const { sites, solver } = this;
    if (sites.size < 2) return;
    solver.propagateModifiedBodyPositionsToColliders();
    const boxes = Array.from(sites.values(), (s) => this.siteBox(s, margin));
    sweepBounds(boxes, (a, b) => {
      if (!allowPair(a.site, b.site)) return;
      const skin = a.site.skin + b.site.skin;
      const pair = a.site.collider.contactCollider(
        b.site.collider,
        skin + margin,
      );
      if (pair) visit(a.site, b.site, pair.distance - skin, pair);
    });
  }

  // [LAW:no-ambient-temporal-coupling] Enabling collision or teleporting a
  // solid body onto a sleeping neighbor must wake both before the host idles.
  wakeOverlaps() {
    const { pendingOverlaps, sites } = this;
    if (!pendingOverlaps.length) return;
    const added = pendingOverlaps.splice(0);
    if (sites.size < 2) return;
    const sleeping = (s: Site<K>) =>
      s.kind === "soft"
        ? s.soft.isSleeping()
        : s.body.isDynamic() && s.body.isSleeping();
    let anySleeping = false;
    for (const s of sites.values())
      if (sleeping(s)) {
        anySleeping = true;
        break;
      }
    if (!anySleeping) return;
    const targets = new Set(added.filter((s) => sites.has(s.collider.handle)));
    if (!targets.size) return;
    this.sweepContacts(
      resolution,
      (a, b) =>
        (targets.has(a) || targets.has(b)) && (sleeping(a) || sleeping(b)),
      (a, b, separation) => {
        if (separation < -resolution) {
          a.surface.wake();
          b.surface.wake();
        }
      },
    );
  }

  // [LAW:nothing-unseen] [LAW:composability] Report all solid pairs currently
  // in actual geometric touch—including resting, fixed/pinned, sleeping, and
  // deformable-to-deformable pairs—while excluding positive-gap predictions.
  touches(): ReadonlyArray<SurfaceContact<K>> {
    const found: Array<SurfaceContact<K>> = [];
    this.sweepContacts(
      resolution,
      () => true,
      (a, b, separation, { point1, point2, normal1 }) => {
        if (separation > resolution) return;
        const shift = a.skin - b.skin;
        found.push({
          a: { key: a.key, interval: [...a.interval] },
          b: { key: b.key, interval: [...b.interval] },
          point: [
            (point1.x + point2.x + normal1.x * shift) / 2,
            (point1.y + point2.y + normal1.y * shift) / 2,
          ],
          normal: [normal1.x, normal1.y],
          separation,
        });
      },
    );
    return found;
  }

  visitSolidTouches(
    visit: (
      a: { readonly partId: number; readonly key: K; readonly interval: Vec },
      b: { readonly partId: number; readonly key: K; readonly interval: Vec },
    ) => void,
  ) {
    this.sweepContacts(
      resolution,
      () => true,
      (a, b, separation) => {
        if (separation <= resolution) visit(a, b);
      },
    );
  }

  // [LAW:one-source-of-truth] Reuse sweepBounds and Rapier's native
  // collider.contactShape(Ball) across rigid and oriented deformable colliders
  // to locate touching material samples without a second geometry representation.
  visitSampleTouches(
    samples: ReadonlyArray<{
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly radius: number;
    }>,
    visit: (
      solid: {
        readonly partId: number;
        readonly key: K;
        readonly interval: Vec;
      },
      sampleId: number,
    ) => void,
  ) {
    const { sites, solver, balls } = this;
    if (!sites.size || !samples.length) return;
    solver.propagateModifiedBodyPositionsToColliders();
    type Box =
      | (SweepBox & { readonly kind: "site"; readonly site: Site<K> })
      | (SweepBox & {
          readonly kind: "sample";
          readonly sample: (typeof samples)[number];
        });
    const boxes: Box[] = [];
    for (const site of sites.values())
      boxes.push({ kind: "site", ...this.siteBox(site, resolution) });
    for (const [index, sample] of samples.entries()) {
      const pad = sample.radius + resolution;
      boxes.push({
        kind: "sample",
        sample,
        handle: -1 - index,
        minX: sample.x - pad,
        maxX: sample.x + pad,
        minY: sample.y - pad,
        maxY: sample.y + pad,
      });
    }
    sweepBounds(boxes, (first, second) => {
      let site: Site<K>;
      let sample: (typeof samples)[number];
      if (first.kind === "site" && second.kind === "sample") {
        site = first.site;
        sample = second.sample;
      } else if (first.kind === "sample" && second.kind === "site") {
        sample = first.sample;
        site = second.site;
      } else {
        return;
      }
      let ball = balls.get(sample.radius);
      if (!ball) {
        ball = new Ball(sample.radius);
        balls.set(sample.radius, ball);
      }
      const contact = site.collider.contactShape(
        ball,
        { x: sample.x, y: sample.y },
        0,
        site.skin + resolution,
      );
      if (contact && contact.distance - site.skin <= resolution)
        visit(site, sample.id);
    });
  }

  step(time: number, seconds: number, dateImpact: boolean) {
    const { sites, solver } = this;
    if (sites.size > 1) solver.propagateModifiedBodyPositionsToColliders();
    let hooks: PhysicsHooks | undefined;
    let usePrediction = !dateImpact;
    if (dateImpact && sites.size > 1) {
      const plan = encounter(sites, solver, seconds);
      seconds = plan.limit;
      hooks = plan.hooks;
      usePrediction = plan.hasConstrained;
    }
    solver.integrationParameters.normalizedPredictionDistance = usePrediction
      ? prediction
      : 0;
    // [LAW:one-source-of-truth] Rapier 0.21 keeps combined coefficients on
    // existing manifolds after either setter. Reassert the same local pose
    // to refresh them in place once a participant is awake.
    for (const site of this.retuned) {
      let paired = false,
        active = false;
      solver.contactPairsWith(site.collider, (other) => {
        paired = true;
        const peer = sites.get(other.handle);
        active ||= isSiteActive(site) || (peer ? isSiteActive(peer) : false);
      });
      if (paired && !active) continue;
      if (active)
        site.collider.setTranslationWrtParent(
          site.collider.translationWrtParent()!,
        );
      this.retuned.delete(site);
    }
    solver.timestep = seconds;
    const patches = this.contacts.step(sites, time, seconds, hooks);
    this.geometryVersion++;
    return { elapsed: seconds, patches };
  }
}
