import {
  ActiveEvents,
  ColliderDesc,
  CompoundFlags,
  Triangle,
  type Collider,
  type RigidBody,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import { Contacts, type ContactSite } from "./contacts.js";
import type { Contact } from "./contract.js";
import { coordinates, type Bounds, type Cut } from "./geometry.js";
import type { Surface } from "./values.js";

const still: Acceleration = { ax: 0, ay: 0, turn: 0 };

export interface SavedSolid {
  readonly handle: number;
  readonly retuned: boolean;
  readonly vertices: readonly Vector[] | undefined;
}

export interface Solid {
  capture(): SavedSolid;
  update(properties: Surface): void;
  wakeNeighbors(): void;
  remove(): void;
}

export interface Acceleration {
  readonly ax: number;
  readonly ay: number;
  readonly turn: number;
}

// [LAW:locality-or-seam] Rapier's userForce() omits joint forces. A moving
// body bounds what its joints can add, whatever kinds of joint it has, so
// contact prediction never learns what any one joint is.
interface MovingSurface {
  readonly radius: number;
  /** What its joints can add over the next `seconds` of travel. */
  jointAcceleration(seconds: number): Acceleration;
  /** Wake it under a changed load, with every body its joints carry that to. */
  wake(): void;
}

interface Site<K> extends ContactSite<K> {
  readonly surface: MovingSurface;
  readonly vertices: readonly Vector[] | undefined;
}

// [LAW:one-source-of-truth] Use the same non-overlapping faces as the
// drawing. A completely tiled rectangle has an exact primitive in Rapier.
// A notch, a cut or disjoint runs must retain their uncovered space.
function footprint({ triangles, interval }: Cut, { sizePx }: Bounds) {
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
  if (twiceArea === 2 * (maxX - minX) * (maxY - minY)) {
    const [left, top] = coordinates([minX, minY], sizePx, interval);
    const [right, bottom] = coordinates([maxX, maxY], sizePx, interval);
    const desc = ColliderDesc.cuboid(
      (right - left) / 2,
      (bottom - top) / 2,
    ).setTranslation((left + right) / 2, (top + bottom) / 2);
    return { desc, vertices: undefined };
  }
  // CompoundFlags applies to 2D edges. TriMeshFlags only handles 3D.
  const point = (p: readonly [number, number]) => {
    const [x, y] = coordinates(p, sizePx, interval);
    return { x, y };
  };
  const faces = triangles.map(
    ([a, b, c]) => new Triangle(point(a), point(b), point(c)),
  );
  const desc = ColliderDesc.compound(
    faces,
    triangles.map(() => ({ x: 0, y: 0 })),
    triangles.map(() => 0),
    CompoundFlags.FIX_INTERNAL_EDGES,
  );
  return { desc, vertices: faces.flatMap(({ a, b, c }) => [a, b, c]) };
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

// A flush edge at 1,800 CSS px can be separated by 0.0001 px in f32.
// [LAW:verifiable-goals] This is a minimum *travel* for the next query.
// Nothing extends either surface or authorizes an impulse across a gap.
const resolution = 5e-7;

function sweep<K>(site: Site<K>, gravity: number, seconds: number) {
  const { body, surface } = site;
  // The centroid can shift when a transfer changes the solver's mass
  // distribution without replacing the contact collider.
  const { radius } = surface;
  const moving = body.isDynamic() && !body.isSleeping();
  const v = body.linvel();
  const force = moving ? body.userForce() : { x: 0, y: 0 };
  const ax = moving ? force.x / body.mass() : 0;
  const ay = moving ? force.y / body.mass() + gravity * body.gravityScale() : 0;
  const spin = Math.abs(body.angvel()) * radius;
  const joints = moving ? surface.jointAcceleration(seconds) : still;
  const extra = moving
    ? joints.turn +
      (Math.abs(body.userTorque()) * radius) / body.principalInertia()
    : 0;
  return { site, v, ax, ay, spin, extra, joints };
}

// [LAW:no-ambient-temporal-coupling] Bound travel to the next possible
// contact. Rapier alone resolves the load, including friction and spin.
function predictInterval<K>(
  sites: ReadonlyMap<number, Site<K>>,
  gravity: number,
  seconds: number,
) {
  let limit = seconds;
  let woke = false;
  const bodies = Array.from(sites.values(), (site) =>
    sweep(site, gravity, seconds),
  );
  for (const [index, a] of bodies.entries()) {
    for (let j = index + 1; j < bodies.length; j++) {
      const b = bodies[j]!;
      if (!a.site.body.isDynamic() && !b.site.body.isDynamic()) continue;
      const dx = a.v.x - b.v.x,
        dy = a.v.y - b.v.y;
      const ax = a.ax - b.ax,
        ay = a.ay - b.ay;
      const turn = a.spin + b.spin,
        extra = a.extra + b.extra;
      const speed = Math.hypot(dx, dy) + turn;
      const gx = a.joints.ax + b.joints.ax,
        gy = a.joints.ay + b.joints.ay;
      const acceleration =
        Math.hypot(Math.abs(ax) + gx, Math.abs(ay) + gy) + extra;
      const reach = seconds * (speed + acceleration * seconds);
      if (!reach) continue;
      const pair = a.site.collider.contactCollider(b.site.collider, reach);
      if (!pair) continue;
      const { distance, normal1: n } = pair;
      // A contact can wake a whole chain. Its sleeping estimates are now
      // stale, even for pairs we already considered. Collect the other
      // wakes in this pass, but never advance time on those estimates.
      if (distance <= resolution) {
        for (const {
          site: { body, surface },
        } of [a, b]) {
          if (!body.isDynamic() || !body.isSleeping()) continue;
          surface.wake();
          woke = true;
        }
      }
      if (woke || distance < -resolution) continue;
      if (distance <= 0) {
        // An impulse can launch a previously stationary neighbor into a
        // second collision. Resolve a closing impact before measuring the
        // next gap, even when both contacts fall inside one display tick.
        const va = a.site.body.velocityAtPoint(pair.point1),
          vb = b.site.body.velocityAtPoint(pair.point2);
        const closing = (va.x - vb.x) * n.x + (va.y - vb.y) * n.y;
        if (closing > 0) limit = Math.min(limit, resolution / closing);
        continue;
      }
      // Parallel travel cannot close a separating plane. When the
      // projections overlap, another span may approach as this one recedes.
      const separation =
        a.site.vertices || b.site.vertices
          ? -support(a.site, n, pair.point1) -
            support(b.site, pair.normal2, pair.point2)
          : distance;
      const separated = separation > 0;
      const v = separated ? Math.max(0, dx * n.x + dy * n.y) + turn : speed;
      const g = separated
        ? Math.max(0, ax * n.x + ay * n.y) +
          extra +
          gx * Math.abs(n.x) +
          gy * Math.abs(n.y)
        : acceleration;
      if (v === 0 && g === 0) continue;
      const gap = Math.max(separated ? separation : distance, resolution);
      // Solve v*t + g*t² = gap without cancellation for small g.
      limit = Math.min(limit, (2 * gap) / (v + Math.sqrt(v * v + 4 * g * gap)));
    }
  }
  return woke ? undefined : limit;
}

export class Solids<K> {
  private readonly sites = new Map<number, Site<K>>();
  private readonly retuned = new Set<Collider>();
  readonly contacts: Contacts<K>;

  constructor(
    private readonly solver: World,
    pending?: ReadonlyArray<Contact<K>>,
  ) {
    // Rapier's default tolerances are for metre-scale objects. Here an
    // ordinary 80 px control spans 0.08 m. Do not solve predicted contacts.
    solver.lengthUnit = 0.08;
    solver.integrationParameters.normalizedPredictionDistance = 0;
    this.contacts = new Contacts(solver, pending);
  }

  add(
    key: K,
    body: RigidBody,
    cut: Cut,
    bounds: Bounds,
    surface: MovingSurface,
    properties: Surface | SavedSolid,
  ): Solid {
    const { solver, sites, retuned } = this;
    // [LAW:one-source-of-truth] Reattach the existing collider in place.
    // Replacing it would discard its current contact manifolds.
    let collider: Collider;
    let vertices: Site<K>["vertices"];
    if ("handle" in properties) {
      collider = solver.getCollider(properties.handle);
      vertices = properties.vertices;
      if (properties.retuned) retuned.add(collider);
    } else {
      const shape = footprint(cut, bounds);
      vertices = shape.vertices;
      collider = solver.createCollider(
        shape.desc
          .setDensity(0)
          .setFriction(properties.friction)
          .setRestitution(properties.restitution)
          .setActiveEvents(ActiveEvents.CONTACT_FORCE_EVENTS),
        body,
      );
    }
    sites.set(collider.handle, {
      key,
      interval: cut.interval,
      body,
      collider,
      surface,
      vertices,
    });
    // Rapier ordinarily wakes affected islands on the next step. An idle
    // host needs the wake before it can even schedule that step.
    // Only contact surfaces collide, and each is a site.
    const neighbor = (other: Collider) => sites.get(other.handle)!.surface;
    const wakeNeighbors = () =>
      solver.contactPairsWith(collider, (other) => neighbor(other).wake());
    return {
      capture: () => ({
        handle: collider.handle,
        retuned: retuned.has(collider),
        vertices,
      }),
      wakeNeighbors,
      update(next) {
        const reducedGrip = Math.fround(next.friction) < collider.friction();
        collider.setFriction(next.friction);
        collider.setRestitution(next.restitution);
        solver.contactPairsWith(collider, (other) => {
          retuned.add(collider);
          // Less static friction can release a settled load. A change
          // in rebound alone supplies no work to a resting pair.
          if (reducedGrip) {
            surface.wake();
            neighbor(other).wake();
          }
        });
      },
      remove() {
        wakeNeighbors();
        retuned.delete(collider);
        sites.delete(collider.handle);
        solver.removeCollider(collider, false);
      },
    };
  }

  step(time: number, seconds: number) {
    const { sites, solver } = this;
    if (sites.size > 1) {
      solver.propagateModifiedBodyPositionsToColliders();
      // Each invalidated prediction leaves strictly fewer sleepers.
      // Only a prediction for the actual awake set reaches Rapier.
      let interval;
      do {
        interval = predictInterval(sites, solver.gravity.y, seconds);
      } while (interval === undefined);
      seconds = interval;
    }
    // [LAW:one-source-of-truth] Rapier 0.21 keeps combined coefficients on
    // existing manifolds after either setter. Reassert the same local pose
    // to refresh them in place once a participant is awake.
    for (const collider of this.retuned) {
      let paired = false,
        active = false;
      solver.contactPairsWith(collider, (other) => {
        paired = true;
        active ||= awake(collider) || awake(other);
      });
      if (paired && !active) continue;
      if (active)
        collider.setTranslationWrtParent(collider.translationWrtParent()!);
      this.retuned.delete(collider);
    }
    solver.timestep = seconds;
    this.contacts.step(sites, time, seconds);
    return seconds;
  }
}

function awake(collider: Collider) {
  const body = collider.parent()!;
  return body.isDynamic() && !body.isSleeping();
}
