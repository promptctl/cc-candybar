import {
  ColliderDesc,
  CompoundFlags,
  ConvexPolygon,
  ShapeType,
  type Collider,
  type Compound,
  type PhysicsHooks,
  type RigidBody,
  type SoftBody,
  type Vector,
  type World,
  SolverFlags,
} from "@dimforge/rapier2d-compat";
import {
  active as isSiteActive,
  ContactPose,
  Contacts,
  type ContactSite,
} from "./contacts.js";
import { MotionError, type Contact, type Vec } from "./contract.js";
import { coordinates, type Bounds, type Cut } from "./geometry.js";
import type { Surface } from "./values.js";

export interface SavedSolid {
  readonly retuned: boolean;
}

export interface Solid {
  capture(): SavedSolid;
  update(properties: Surface): void;
  wakeNeighbors(): void;
  remove(): void;
}

interface MovingSurface {
  readonly radius: number;
  readonly held: boolean;
  wake(): void;
}

interface Site<K> extends ContactSite<K> {
  readonly surface: MovingSurface;
  readonly vertices: readonly Vector[] | undefined;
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

// [LAW:single-enforcer] Validate positive float32 area in translation-invariant
// edge vectors before trusting vertices to Rapier's skipConvexHullComputation path.
function polygon(pts: Float32Array) {
  const x0 = pts[0]!,
    y0 = pts[1]!;
  let twice = 0;
  for (let i = 2; i + 3 < pts.length; i += 2) {
    const ax = Math.fround(pts[i]! - x0),
      ay = Math.fround(pts[i + 1]! - y0);
    const bx = Math.fround(pts[i + 2]! - x0),
      by = Math.fround(pts[i + 3]! - y0);
    const cross = Math.fround(Math.fround(ax * by) - Math.fround(ay * bx));
    if (!(cross > 0)) throw new MotionError("Cannot resolve a material face");
    twice += cross;
  }
  if (!(Math.fround(twice) > 0))
    throw new MotionError("Cannot resolve a material face");
  return new ConvexPolygon(pts, true);
}

export function footprint(
  { triangles, interval }: Cut,
  { sizePx }: Bounds,
): ColliderDesc {
  const at = (p: Vec) => {
    const [x, y] = coordinates(p, sizePx, interval);
    return { x, y };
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

  // A single triangle is already convex, so it needs neither a compound
  // wrapper nor full-vertex support projection.
  if (triangles.length === 1) {
    const points = new Float32Array(
      triangles[0]!.flatMap((p) => {
        const { x, y } = at(p);
        return [x, y];
      }),
    );
    return new ColliderDesc(polygon(points));
  }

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
      shapes.push(
        polygon(
          new Float32Array(
            face.flatMap((p) => {
              const { x, y } = at(p);
              return [x, y];
            }),
          ),
        ),
      );
    }
  }
  return ColliderDesc.compound(
    shapes,
    shapes.map(() => ({ x: 0, y: 0 })),
    shapes.map(() => 0),
    CompoundFlags.FIX_INTERNAL_EDGES,
  );
}

// [LAW:one-source-of-truth] Read compound sub-polygon vertices directly from
// Rapier's collider shape so support() never stores a second copy on Rigid.
function compoundVertices(collider: Collider): readonly Vector[] | undefined {
  if (collider.shapeType() !== ShapeType.Compound) return undefined;
  const { shapes } = collider.shape as Compound;
  const vertices: Vector[] = [];
  for (const part of shapes) {
    const data = (part as ConvexPolygon).vertices;
    for (let i = 0; i < data.length; i += 2)
      vertices.push({ x: data[i]!, y: data[i + 1]! });
  }
  return vertices;
}

// [LAW:one-source-of-truth] A box's witness bounds its whole face.
// A compound's witness only bounds one triangle. Project all vertices
// onto the same normal in the collider's local frame.
function support<K>(
  { vertices, collider }: Site<K>,
  n: Vector,
  witness: Vector,
) {
  if (!vertices) return n.x * witness.x + n.y * witness.y;
  const origin = collider.translation(),
    angle = collider.rotation(),
    c = Math.cos(angle),
    s = Math.sin(angle);
  const nx = n.x * c + n.y * s,
    ny = n.y * c - n.x * s;
  let extent = -Infinity;
  for (const p of vertices) extent = Math.max(extent, nx * p.x + ny * p.y);
  return n.x * origin.x + n.y * origin.y + extent;
}

// Known flight can date an impact even if the other body hangs from a
// spring. Keep every body in that sweep. Rapier also solves joint loads
// that arise during a step, including motion from rest. Only those pairs
// need predictive impulses across a gap during a dated interval.
const prediction = 0.02; // Rapier's normal contact horizon, 1.6 mm for an 80 mm control.
const resolution = 5e-7; // f32 travel resolution for a metre-scale world

function flight<K>(site: Site<K>, gravity: number, seconds: number) {
  const { body, surface } = site;
  const dynamic = body.isDynamic();
  const moving = dynamic && !body.isSleeping();
  const constrained = dynamic && surface.held;
  const v = body.linvel();
  const force = moving ? body.userForce() : { x: 0, y: 0 };
  const ax = moving ? force.x / body.mass() : 0;
  const ay = moving ? force.y / body.mass() + gravity * body.gravityScale() : 0;
  const spin = Math.abs(body.angvel()) * surface.radius;
  const extra = moving
    ? (Math.abs(body.userTorque()) * surface.radius) / body.principalInertia()
    : 0;
  const { x, y } = body.worldCom();
  const radius = surface.radius + resolution;
  const rx = radius + seconds * (Math.abs(v.x) + seconds * Math.abs(ax));
  const ry = radius + seconds * (Math.abs(v.y) + seconds * Math.abs(ay));
  return {
    site,
    dynamic,
    constrained,
    v,
    ax,
    ay,
    spin,
    extra,
    x,
    y,
    radius,
    rx,
    ry,
  };
}

type Flight<K> = ReturnType<typeof flight<K>>;

function arrival<K>(
  a: Flight<K>,
  b: Flight<K>,
  seconds: number,
  touching?: Map<number, Set<number>>,
) {
  const dx = a.v.x - b.v.x,
    dy = a.v.y - b.v.y;
  const ax = a.ax - b.ax,
    ay = a.ay - b.ay;
  // Once a nearer encounter shortens the horizon, most of the original
  // candidates cannot reach one another. Discard them before entering WASM.
  const extent = a.radius + b.radius;
  if (
    Math.abs(a.x - b.x) >
      extent + seconds * (Math.abs(dx) + seconds * Math.abs(ax)) ||
    Math.abs(a.y - b.y) >
      extent + seconds * (Math.abs(dy) + seconds * Math.abs(ay))
  )
    return seconds;
  const turn = a.spin + b.spin,
    extra = a.extra + b.extra;
  const speed = Math.hypot(dx, dy) + turn;
  const acceleration = Math.hypot(ax, ay) + extra;
  const reach = seconds * (speed + acceleration * seconds);
  if (!reach && !touching) return seconds;
  const pair = a.site.collider.contactCollider(b.site.collider, reach);
  if (!pair) return seconds;
  const { distance, normal1: n } = pair;
  if (distance <= 0) {
    if (touching) {
      const i = a.site.collider.handle,
        j = b.site.collider.handle;
      const neighbors = touching.get(i) ?? new Set<number>();
      neighbors.add(j);
      touching.set(i, neighbors);
    }
    if (distance < -resolution || !reach) return seconds;
    // A closing impact can launch another body within this same tick.
    const va = a.site.body.velocityAtPoint(pair.point1),
      vb = b.site.body.velocityAtPoint(pair.point2);
    const closing = (va.x - vb.x) * n.x + (va.y - vb.y) * n.y;
    return closing > 0 ? Math.min(seconds, resolution / closing) : seconds;
  }
  // A compound may have a second span approaching as the nearest recedes.
  const separation =
    a.site.vertices || b.site.vertices
      ? -support(a.site, n, pair.point1) -
        support(b.site, pair.normal2, pair.point2)
      : distance;
  const separated = separation > 0;
  const v = separated ? Math.max(0, dx * n.x + dy * n.y) + turn : speed;
  const g = separated ? Math.max(0, ax * n.x + ay * n.y) + extra : acceleration;
  if (v === 0 && g === 0) return seconds;
  const gap = Math.max(separated ? separation : distance, resolution);
  // Solve v*t + g*t² = gap without cancellation for small g.
  return Math.min(seconds, (2 * gap) / (v + Math.sqrt(v * v + 4 * g * gap)));
}

function encounter<K>(
  sites: ReadonlyMap<number, Site<K>>,
  gravity: number,
  seconds: number,
) {
  const constrained = new Set<number>();
  const flights: Array<Flight<K>> = [];
  let width = 0,
    height = 0;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const site of sites.values()) {
    // A deforming surface has no single flight. Its native mesh and
    // particle skin participate in Rapier's predictive contact solve.
    if (site.soft) {
      constrained.add(site.collider.handle);
      continue;
    }
    const f = flight(site, gravity, seconds);
    if (f.constrained) constrained.add(site.collider.handle);
    flights.push(f);
    width += f.rx;
    height += f.ry;
    left = Math.min(left, f.x);
    top = Math.min(top, f.y);
    right = Math.max(right, f.x);
    bottom = Math.max(bottom, f.y);
  }
  const touching = constrained.size
    ? new Map<number, Set<number>>()
    : undefined;
  // Sweep along the axis with more room between swept bounds. This
  // handles both strips and columns and avoids sorting along a fast throw.
  const horizontal = (right - left) * height >= (bottom - top) * width;
  const axis = horizontal ? "x" : "y",
    radius = horizontal ? "rx" : "ry";
  flights.sort((a, b) => a[axis] - a[radius] - (b[axis] - b[radius]));
  let limit = seconds;
  for (const [i, a] of flights.entries()) {
    for (let j = i + 1; j < flights.length; j++) {
      const b = flights[j]!;
      if (b[axis] - b[radius] > a[axis] + a[radius]) break;
      if (!a.dynamic && !b.dynamic) continue;
      limit = arrival(
        a,
        b,
        limit,
        a.constrained || b.constrained ? undefined : touching,
      );
    }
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
  return { limit, hooks };
}

const allContacts: PhysicsHooks = {
  filterContactPair: () => SolverFlags.COMPUTE_IMPULSE,
  filterIntersectionPair: () => true,
};

export class Solids<K> {
  private readonly sites = new Map<number, Site<K>>();
  private readonly retuned = new Set<Site<K>>();
  private readonly pendingOverlaps: Array<Site<K>> = [];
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
    key: K,
    body: RigidBody,
    target: Collider | SoftBody,
    interval: Vec,
    surface: MovingSurface,
    properties?: Surface | SavedSolid,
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
    return this.add(key, body, target, interval, surface, properties);
  }

  private add(
    key: K,
    body: RigidBody,
    target: Collider | SoftBody,
    interval: Vec,
    surface: MovingSurface,
    properties: Surface | SavedSolid,
  ): Solid {
    const { solver, sites, retuned, pendingOverlaps } = this;
    const soft = "meshCollider" in target ? target : undefined;
    const collider =
      "meshCollider" in target ? target.meshCollider(0)! : target;
    const vertices = soft ? undefined : compoundVertices(collider);
    const site: Site<K> = {
      start: new ContactPose(),
      key,
      interval,
      body,
      collider,
      surface,
      soft,
      vertices,
    };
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
    const applySurface = (next: Surface) => {
      const reducedGrip = Math.fround(next.friction) < collider.friction();
      collider.setFriction(next.friction);
      collider.setRestitution(next.restitution);
      solver.contactPairsWith(collider, (other) => {
        if (!soft) retuned.add(site);
        // Less static friction can release a settled load. A change
        // in rebound alone supplies no work to a resting pair.
        if (reducedGrip) {
          surface.wake();
          wakeNeighbor(other);
        }
      });
    };
    if ("retuned" in properties) {
      if (properties.retuned && !soft) retuned.add(site);
    } else {
      applySurface(properties);
      collider.setCollisionGroups(0xffffffff);
      pendingOverlaps.push(site);
    }
    sites.set(collider.handle, site);
    return {
      capture: () => ({ retuned: retuned.has(site) }),
      wakeNeighbors,
      update: applySurface,
      remove() {
        let paired = false;
        solver.contactPairsWith(collider, (other) => {
          paired = true;
          wakeNeighbor(other);
        });
        if (paired) surface.wake();
        retuned.delete(site);
        sites.delete(collider.handle);
        collider.setCollisionGroups(0);
      },
    };
  }

  // [LAW:no-ambient-temporal-coupling] Enabling collision on an already
  // overlapping sleeping body must wake both sides before the host sleeps.
  wakeOverlaps() {
    const { pendingOverlaps, sites, solver } = this;
    if (!pendingOverlaps.length) return;
    const added = pendingOverlaps.splice(0);
    if (sites.size < 2) return;
    solver.propagateModifiedBodyPositionsToColliders();
    const box = (site: Site<K>) => {
      const { x, y } = site.soft
        ? site.soft.centerOfMass()
        : site.body.worldCom();
      const skin = site.soft ? site.collider.contactSkin() : 0;
      const r = site.surface.radius + skin + resolution;
      return { site, x, y, r, skin };
    };
    const all = Array.from(sites.values(), box).sort(
      (a, b) => a.x - a.r - (b.x - b.r),
    );
    const targets = new Set(added.filter((s) => sites.has(s.collider.handle)));
    for (const [i, a] of all.entries()) {
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j]!;
        if (b.x - b.r > a.x + a.r) break;
        if (!targets.has(a.site) && !targets.has(b.site)) continue;
        if (Math.abs(a.y - b.y) > a.r + b.r) continue;
        const skin = a.skin + b.skin;
        const pair = a.site.collider.contactCollider(b.site.collider, skin);
        if (pair && pair.distance - skin < -resolution) {
          a.site.surface.wake();
          b.site.surface.wake();
        }
      }
    }
  }

  step(time: number, seconds: number, dateImpact: boolean) {
    const { sites, solver } = this;
    let hooks: PhysicsHooks | undefined;
    if (dateImpact && sites.size > 1) {
      solver.propagateModifiedBodyPositionsToColliders();
      const plan = encounter(sites, solver.gravity.y, seconds);
      seconds = plan.limit;
      hooks = plan.hooks;
    }
    solver.integrationParameters.normalizedPredictionDistance =
      hooks || !dateImpact ? prediction : 0;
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
    this.contacts.step(sites, time, seconds, hooks ?? allContacts);
    return seconds;
  }
}
