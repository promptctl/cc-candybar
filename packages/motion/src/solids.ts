import {
  Bvh,
  ColliderDesc,
  CompoundFlags,
  ConvexPolygon,
  TriMesh,
  type Shape,
  ShapeContact,
  RotationOps,
  VectorOps,
  type Collider,
  type RigidBody,
  type SoftBody,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import {
  active as isSiteActive,
  ContactPose,
  Contacts,
  touchResolution,
  type ContactSite,
} from "./contacts.js";
import {
  MotionError,
  type Contact,
  type SurfaceContact,
  type Vec,
} from "./contract.js";
import { coordinates, type Bounds, type Cut } from "./geometry.js";
import type { ContactSurface } from "./values.js";

// Rapier stores group membership in the upper half and the accepted groups
// in the lower half. Scene-only debris belongs to group 1 and excludes it.
const debrisGroups = 0x0001fffe;
type FragmentRole =
  | "loose"
  | { readonly backing: number; readonly admission: symbol };
export type ExposedSurface = ContactSurface & {
  readonly fragment?: FragmentRole;
};

export function detachedSurface(
  surface?: ContactSurface,
): ExposedSurface | undefined {
  return surface && { ...surface, fragment: "loose" };
}

export interface SavedSolid {
  readonly retuned: boolean;
  readonly fragment?: FragmentRole;
}

export interface Solid {
  capture(): SavedSolid;
  update(properties: ExposedSurface): void;
  wakeNeighbors(): void;
  invalidate(): void;
  repositioned(): void;
  remove(): void;
}

interface MovingSurface {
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

type Site<K> = ContactSite<K> &
  SolidTarget & {
    readonly surface: MovingSurface;
    fragment: FragmentRole | undefined;
  };
type RigidSite<K> = Extract<Site<K>, { readonly kind: "rigid" }>;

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
      if (!(turn > 0) || collinear(ax, ay, bx, by)) return undefined;
    }
  }
  return new ConvexPolygon(pts, true);
}

function polygon(pts: Float32Array): ConvexPolygon {
  const poly = tryPolygon(pts);
  if (!poly) throw new MotionError("Cannot resolve a material face");
  return poly;
}

// Parry ConvexPolygon::from_convex_polyline removes a corner when
// adjacent normals agree to sqrt(f32::EPSILON). On a triangle that loses
// the entire shape. Match the float32 edge normalization and dot product
// in Parry, including rounding at the threshold. Rotation preserves the dot.
const f32 = Math.fround;
const parallel = f32(1 - f32(Math.sqrt(2 ** -23)));
function inverseLength(x: number, y: number) {
  const squared = f32(f32(x * x) + f32(y * y));
  return f32(1 / f32(Math.sqrt(squared)));
}
function collinear(ax: number, ay: number, bx: number, by: number) {
  if (ax * bx + ay * by <= 0) return false;
  const a = inverseLength(ax, ay);
  const b = inverseLength(bx, by);
  const x = f32(f32(ax * a) * f32(bx * b));
  const y = f32(f32(ay * a) * f32(by * b));
  return f32(x + y) > parallel;
}

function appendFace(shapes: ConvexPolygon[], pts: Float32Array) {
  for (let i = 0; i < 6; i += 2) {
    const j = (i + 2) % 6,
      k = (i + 4) % 6;
    const ax = pts[i]!,
      ay = pts[i + 1]!,
      bx = pts[j]!,
      by = pts[j + 1]!,
      cx = pts[k]!,
      cy = pts[k + 1]!;
    if (!collinear(f32(bx - ax), f32(by - ay), f32(cx - bx), f32(cy - by)))
      continue;
    // The altitude from the obtuse vertex divides the same face into
    // two right triangles. Keep polygon mass properties for both.
    const dx = cx - ax,
      dy = cy - ay;
    const u = ((bx - ax) * dx + (by - ay) * dy) / (dx * dx + dy * dy);
    const x = ax + u * dx,
      y = ay + u * dy;
    shapes.push(
      polygon(new Float32Array([ax, ay, bx, by, x, y])),
      polygon(new Float32Array([x, y, bx, by, cx, cy])),
    );
    return;
  }
  shapes.push(polygon(pts));
}

// Each clipped cell can contribute several triangle fans. Only triangles
// sharing a root and the previous radial edge belong to the same fan.
function fanEnd(triangles: Cut["triangles"], start: number) {
  const root = triangles[start]![0];
  let end = start + 1;
  while (end < triangles.length) {
    const [a, b] = triangles[end]!;
    const rim = triangles[end - 1]![2];
    if (
      a[0] !== root[0] ||
      a[1] !== root[1] ||
      b[0] !== rim[0] ||
      b[1] !== rim[1]
    )
      break;
    end++;
  }
  return end;
}

export function footprint(
  { triangles, interval }: Cut,
  { sizePx }: Bounds,
): ColliderDesc {
  const at = (p: Vec) => {
    const [x, y] = coordinates(p, sizePx, interval);
    return { x, y };
  };
  const pointsOf = (pts: readonly Vec[]) => {
    const result = new Float32Array(pts.length * 2);
    for (let i = 0; i < pts.length; i++) {
      const p = at(pts[i]!);
      result[2 * i] = p.x;
      result[2 * i + 1] = p.y;
    }
    return result;
  };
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

  // [LAW:one-source-of-truth] Use one native shape per convex fan, including
  // inside compounds. Test each run once. If it bends inward or loses
  // precision in float32, keep its faces instead of filling in a notch.
  const shapes: ConvexPolygon[] = [];
  let end = 0;
  for (let i = 0; i < triangles.length; i++) {
    const face = triangles[i]!;
    if (i >= end) {
      end = fanEnd(triangles, i);
      if (end > i + 1) {
        const ring = [...face];
        for (let j = i + 1; j < end; j++) ring.push(triangles[j]![2]);
        const fan = tryPolygon(pointsOf(ring));
        if (fan) {
          shapes.push(fan);
          i = end - 1;
          continue;
        }
      }
    }
    // A rectangular span may use a different triangle ordering. Removing
    // its diagonal keeps it from becoming a speculative contact normal.
    const next = triangles[i + 1];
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
      appendFace(shapes, pointsOf(face));
    }
  }
  if (shapes.length === 1) return new ColliderDesc(shapes[0]!);
  return ColliderDesc.compound(
    shapes,
    shapes.map(() => ({ x: 0, y: 0 })),
    shapes.map(() => 0),
    CompoundFlags.FIX_INTERNAL_EDGES,
  );
}

const zero: Vector = { x: 0, y: 0 };

// A soft collider is a boundary. Use its actual filled cells for geometric
// queries. A single convex ring can be queried as one solid, with no internal
// cell seams. Multiple rings, reversals and folds retain the triangulation.
function filled(soft: SoftBody, xy: Float32Array): Shape {
  const cells = soft.cells();
  const mesh = () => new TriMesh(xy, cells);
  // A folded cell can extend outside a still-convex perimeter. The hull
  // would bridge empty space between the fold and the rest of the sheet.
  for (let i = 0; i < cells.length; i += 3) {
    const a = 2 * cells[i]!,
      b = 2 * cells[i + 1]!,
      c = 2 * cells[i + 2]!;
    const abX = xy[b]! - xy[a]!,
      abY = xy[b + 1]! - xy[a + 1]!;
    const acX = xy[c]! - xy[a]!,
      acY = xy[c + 1]! - xy[a + 1]!;
    if (abX * acY <= abY * acX) return mesh();
  }
  const edges = soft.meshIndices(0);
  const next = new Int32Array(xy.length / 2).fill(-1);
  for (let i = 0; i < edges.length; i += 2) {
    const a = edges[i]!;
    if (next[a] !== -1) return mesh();
    next[a] = edges[i + 1]!;
  }
  // Count upward crossings of one direction to exclude a self-intersecting
  // ring that always turns left but winds more than once.
  const start = edges[0]!;
  let a = start,
    turns = 0;
  for (let i = 0; i < edges.length; i += 2) {
    const b = next[a]!;
    if (b < 0 || (i > 0 && a === start)) return mesh();
    const c = next[b]!;
    if (c < 0) return mesh();
    const x = xy[2 * b]! - xy[2 * a]!,
      y = xy[2 * b + 1]! - xy[2 * a + 1]!;
    const u = xy[2 * c]! - xy[2 * b]!,
      v = xy[2 * c + 1]! - xy[2 * b + 1]!;
    const cross = x * v - y * u;
    if (cross < 0 || (cross === 0 && x * u + y * v <= 0)) return mesh();
    if (y <= 0 && v > 0) turns++;
    a = b;
  }
  return a === start && turns === 1 ? new ConvexPolygon(xy, false) : mesh();
}

type Geometry = {
  readonly partId: number;
  readonly skin: number;
  readonly collider: Collider;
} & (
  | { readonly kind: "rigid" }
  | { readonly kind: "soft"; readonly soft: SoftBody }
);
type Face<K> = Geometry & {
  readonly key: K | null;
  readonly fragment: FragmentRole | undefined;
};

interface ContactPair<T> {
  a: T;
  b: T;
  separation: number;
  contact: ShapeContact;
}
type Touch<K> = ContactPair<Site<K>>;

function sleeping(site: Site<unknown>) {
  return site.kind === "soft"
    ? site.soft.isSleeping()
    : site.body.isDynamic() && site.body.isSleeping();
}

function bounds(sites: readonly Geometry[]) {
  const boxes = new Float32Array(4 * sites.length);
  for (const [i, site] of sites.entries()) {
    const { mins, maxs } =
      site.kind === "soft"
        ? site.soft.computeParticleAabb()
        : site.collider.computeAabb();
    const pad = site.skin + touchResolution;
    boxes[4 * i] = mins.x - pad;
    boxes[4 * i + 1] = mins.y - pad;
    boxes[4 * i + 2] = maxs.x + pad;
    boxes[4 * i + 3] = maxs.y + pad;
  }
  return boxes;
}

// Shape.contactShape rebuilds both native shapes on every call. Retain the
// FEM mesh and its spatial index for the lifetime of this pose alone.
class FilledQueries {
  private readonly shapes = new Map<SoftBody, ReturnType<Shape["intoRaw"]>>();
  private readonly origin = VectorOps.intoRaw(zero);
  private readonly rotation = RotationOps.intoRaw(0);

  private shape(soft: SoftBody) {
    let shape = this.shapes.get(soft);
    if (!shape) {
      shape = filled(soft, soft.particlePositions()).intoRaw();
      this.shapes.set(soft, shape);
    }
    return shape;
  }

  contact(solver: World, a: Geometry, b: SoftBody, margin: number) {
    const { origin, rotation } = this;
    const shape = this.shape(b);
    const hit =
      a.kind === "rigid"
        ? solver.colliders.raw.coContactShape(
            a.collider.handle,
            shape,
            origin,
            rotation,
            margin,
          )
        : this.shape(a.soft).contactShape(
            origin,
            rotation,
            shape,
            origin,
            rotation,
            margin,
          );
    return hit && ShapeContact.fromBuffer(hit);
  }

  free() {
    for (const shape of this.shapes.values()) shape.free();
    this.origin.free();
    this.rotation.free();
  }
}

export class Solids<K> {
  private readonly sites = new Map<number, Site<K>>();
  private readonly retuned = new Set<RigidSite<K>>();
  private readonly pendingOverlaps = new Set<Site<K>>();
  private observed?: ReadonlyArray<Touch<K>>;
  readonly contacts: Contacts<K>;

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
    key: K | null,
    target: SolidTarget,
    interval: Vec,
    surface: MovingSurface,
    properties?: ExposedSurface | SavedSolid,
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
    key: K | null,
    target: SolidTarget,
    interval: Vec,
    surface: MovingSurface,
    properties: ExposedSurface | SavedSolid,
  ): Solid {
    const { solver, sites, retuned, pendingOverlaps } = this;
    const collider =
      target.kind === "soft" ? target.soft.meshCollider(0)! : target.collider;
    const base = {
      fragment: properties.fragment,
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
        : { ...base, ...target, skin: 0 };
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
    const applySurface = (next: ExposedSurface) => {
      site.fragment = next.fragment;
      const reducedGrip = Math.fround(next.friction) < collider.friction();
      collider.setCollisionGroups(
        next.fragment && next.fragmentContacts === "scene"
          ? debrisGroups
          : 0xffffffff,
      );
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
      pendingOverlaps.add(site);
    }
    sites.set(collider.handle, site);
    const bumpGeometry = () => this.invalidatePose();
    bumpGeometry();
    return {
      capture: () => ({
        fragment: site.fragment,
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
        pendingOverlaps.add(site);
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
        pendingOverlaps.delete(site);
        sites.delete(collider.handle);
        collider.setCollisionGroups(0);
        bumpGeometry();
      },
    };
  }

  private invalidatePose() {
    this.observed = undefined;
  }

  contactWork(collider: Collider) {
    return this.sites.get(collider.handle)?.start.work ?? 0;
  }

  // [LAW:single-enforcer] Loose matter can collide but reserves no layout
  // space. Query the intended footprint, including against other seats
  // accepted in this same solve, in stable admission order.
  clearSeats<T extends { key: K; admission: symbol; backing: Collider }>(
    candidates: T[],
  ): T[] {
    // A lock can have a residual rotation even at rest. Reserve the exact
    // backing: a pair of coincident cuboids can report zero depth otherwise.
    const sites: Array<Face<K>> = [];
    for (const site of this.sites.values()) {
      if (site.fragment === "loose") continue;
      sites.push(
        site.fragment
          ? {
              ...site,
              collider: this.solver.getCollider(site.fragment.backing),
            }
          : site,
      );
    }
    const occupied = sites.length;
    for (const { key, admission, backing } of candidates) {
      sites.push({
        key,
        partId: -1 - sites.length,
        kind: "rigid",
        fragment: { backing: backing.handle, admission },
        collider: backing,
        skin: 0,
      });
    }
    return this.query(sites, (index, touch) => {
      const accepted = new Set<number>();
      return candidates.filter((_, i) => {
        const seat = sites[occupied + i]!;
        const hits = index.intersectionsWithAabbs(bounds([seat]));
        for (let n = 0; n < hits.length; n += 2) {
          const j = hits[n]!;
          if (j >= occupied && !accepted.has(j)) continue;
          const other = sites[j]!;
          // [LAW:one-source-of-truth] Seats of one support partition its
          // sheet by construction. Native compound contacts can report
          // penetration along shared internal edges of those exact cuts.
          if (
            other.fragment &&
            other.fragment !== "loose" &&
            other.key === seat.key &&
            other.fragment.admission === candidates[i]!.admission
          )
            continue;
          const gap = touch(seat, other)?.separation;
          if (gap !== undefined && gap < -touchResolution) return false;
        }
        accepted.add(occupied + i);
        return true;
      });
    });
  }

  dispose() {
    this.invalidatePose();
    this.contacts.dispose();
  }

  // The world's broad phase describes the last step. Index current geometry,
  // including filled sheets and edits made before a step.
  private query<T, G extends Geometry>(
    sites: readonly G[],
    visit: (
      index: Bvh,
      touch: (first: G, second: G) => ContactPair<G> | undefined,
    ) => T,
  ): T {
    this.solver.propagateModifiedBodyPositionsToColliders();
    const index = new Bvh(bounds(sites));
    let filled: FilledQueries | undefined;
    try {
      return visit(index, (first, second) => {
        // Orient the normal by material identity, independent of tree order.
        const a = first.partId < second.partId ? first : second;
        const b = first.partId < second.partId ? second : first;
        const skin = a.skin + b.skin;
        const margin = skin + touchResolution;
        let contact: ShapeContact | null | undefined;
        if (b.kind === "soft")
          contact = (filled ??= new FilledQueries()).contact(
            this.solver,
            a,
            b.soft,
            margin,
          );
        else if (a.kind === "soft") {
          // Rapier takes the rigid collider first. Reverse both witnesses.
          const hit = (filled ??= new FilledQueries()).contact(
            this.solver,
            b,
            a.soft,
            margin,
          );
          if (hit)
            contact = new ShapeContact(
              hit.distance,
              hit.point2,
              hit.point1,
              hit.normal2,
              hit.normal1,
            );
        } else contact = a.collider.contactCollider(b.collider, margin);
        if (contact && contact.distance - skin <= touchResolution)
          return { a, b, separation: contact.distance - skin, contact };
        return undefined;
      });
    } finally {
      index.free();
      filled?.free();
    }
  }

  private touching(): ReadonlyArray<Touch<K>> {
    if (this.sites.size < 2) return [];
    if (this.observed) return this.observed;
    const sites = Array.from(this.sites.values()).filter((s) => s.key !== null);
    if (sites.length < 2) return [];
    this.observed = this.query(sites, (index, touch) => {
      const pairs: Array<Touch<K>> = [];
      const candidates = index.intersectingPairs();
      for (let i = 0; i < candidates.length; i += 2) {
        const hit = touch(sites[candidates[i]!]!, sites[candidates[i + 1]!]!);
        if (hit) pairs.push(hit);
      }
      return pairs;
    });
    return this.observed;
  }

  // [LAW:no-ambient-temporal-coupling] Enabling collision or teleporting a
  // solid body onto a sleeping neighbor must wake both before the host idles.
  wakeOverlaps() {
    const { pendingOverlaps, sites } = this;
    if (!pendingOverlaps.size) return;
    const changed: Array<Site<K>> = [];
    const unchanged: Array<Site<K>> = [];
    if (sites.size > 1) {
      for (const site of sites.values())
        if (sleeping(site))
          (pendingOverlaps.has(site) ? changed : unchanged).push(site);
    }
    // An unchanged sleeper can only gain an overlap with a changed site.
    // A changed sleeper can also land on a stationary wall.
    if (unchanged.length) this.wake(unchanged, Array.from(pendingOverlaps));
    if (changed.length) this.wake(changed, Array.from(sites.values()));
    pendingOverlaps.clear();
  }

  private wake(
    sleepers: ReadonlyArray<Site<K>>,
    sites: ReadonlyArray<Site<K>>,
  ) {
    // Keep excluded debris out of the query altogether. Testing the mask
    // after an overlap query would still enumerate a dense pile per sleeper.
    const debris: Array<Site<K>> = [];
    const ordinary: Array<Site<K>> = [];
    for (const site of sleepers)
      (site.collider.collisionGroups() === debrisGroups
        ? debris
        : ordinary
      ).push(site);
    if (ordinary.length) this.wakeAgainst(ordinary, sites);
    if (debris.length) {
      const scene = sites.filter(
        (s) => s.collider.collisionGroups() !== debrisGroups,
      );
      if (scene.length) this.wakeAgainst(debris, scene);
    }
  }

  private wakeAgainst(
    sleepers: ReadonlyArray<Site<K>>,
    sites: ReadonlyArray<Site<K>>,
  ) {
    this.query(sites, (index, touch) => {
      for (const site of sleepers) {
        if (!sleeping(site)) continue;
        // One sleeper at a time bounds candidate storage even in a pile.
        // A single penetration is enough to schedule the next step.
        const hits = index.intersectionsWithAabbs(bounds([site]));
        for (let i = 0; i < hits.length; i += 2) {
          const other = sites[hits[i]!]!;
          if (other === site) continue;
          const hit = touch(site, other);
          if (hit && hit.separation < -touchResolution) {
            hit.a.surface.wake();
            hit.b.surface.wake();
            break;
          }
        }
      }
    });
  }

  // [LAW:nothing-unseen] [LAW:composability] Report all solid pairs currently
  // in actual geometric touch—including resting, fixed/pinned, sleeping, and
  // deformable-to-deformable pairs—while excluding positive-gap predictions.
  touches(): ReadonlyArray<SurfaceContact<K>> {
    return this.touching().map(
      ({
        a,
        b,
        separation,
        contact: { point1, point2, normal1 },
      }): SurfaceContact<K> => {
        const shift = a.skin - b.skin;
        return {
          a: { key: a.key!, interval: [...a.interval] },
          b: { key: b.key!, interval: [...b.interval] },
          point: [
            (point1.x + point2.x + normal1.x * shift) / 2,
            (point1.y + point2.y + normal1.y * shift) / 2,
          ],
          normal: [normal1.x, normal1.y],
          separation,
        };
      },
    );
  }

  step(time: number, seconds: number) {
    const { sites, solver } = this;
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
    const losses = this.contacts.step(sites, time, seconds);
    this.invalidatePose();
    return losses;
  }
}
