import { connectedRegions, type RegionId } from "./bonds.js";
import {
  inUnit,
  type Components,
  type Point,
  type Quantity,
} from "./description.js";
import { Division, type DivisionSeam } from "./division.js";
import { capturePoint } from "./geometry.js";
import { plateMass } from "./region.js";

import { surfaceDensity, type CohesiveLaw } from "./physical-material.js";

export interface CohesiveSheet<S extends symbol> {
  readonly thickness: Quantity<"m">;
  readonly density: Quantity<"kg/m³">;
  readonly material: CohesiveLaw | ((wall: DivisionSeam<S>) => CohesiveLaw);
}

export interface OpeningPulse<S extends symbol> {
  readonly energy: Quantity<"J">;
  readonly duration: Quantity<"s">;
  /** Initial relative velocity field. Its amplitude is set by the supplied energy. */
  readonly profile: (centre: Point<S>) => Components<number>;
}

export interface SheetSeparation<S extends symbol> {
  readonly division: Division<S>;
  /** Linear impulse (N s) and couple about each part centre (N m s). */
  readonly motion: ReadonlyArray<
    Readonly<{ id: RegionId; x: number; y: number; angular: number }>
  >;
}

function positive<U extends string>(unit: U, quantity: Quantity<NoInfer<U>>) {
  const n = inUnit(unit, quantity);
  if (n <= 0) throw RangeError("expected positive " + unit);
  return n;
}

/** Local expansion in the sheet plane. Material coordinates are metres. */
export function radialPulse<S extends symbol>(
  at: Point<S>,
  radius: Quantity<"m">,
) {
  const origin = capturePoint(at.frame, at);
  const r = positive("m", radius);
  return (p: Point<S>) => {
    if (p.frame !== origin.frame) throw RangeError("different pulse frame");
    const x = p.x - origin.x,
      y = p.y - origin.y;
    const weight = Math.exp(-(x * x + y * y) / (2 * r * r));
    return { x: x * weight, y: y * weight };
  };
}

function initialState<S extends symbol>(
  mesh: Division<S>,
  surfaceDensity: number,
  profile: OpeningPulse<S>["profile"],
  joules: number,
) {
  const nodes = mesh.parts.map(({ id, region }) => {
    const { centroid, mass, inertia } = plateMass(region, {
      metresPerUnit: 1,
      kilogramsPerSquareMetre: surfaceDensity,
    });
    const { x: vx, y: vy } = profile(centroid);
    return {
      id,
      x: centroid.x,
      y: centroid.y,
      mass,
      inertia,
      centroid,
      spin: 0,
      angle: 0,
      torque: 0,
      bending: 0,
      radius: 0,
      bondedLength: 0,
      arrival: Infinity,
      vx,
      vy,
      dx: 0,
      dy: 0,
      fx: 0,
      fy: 0,
      stiffness: 0,
    };
  });
  // Constant translation has exactly zero deforming energy, even when a
  // mass-weighted average would round to a slightly different velocity.
  const first = nodes[0]!;
  if (nodes.every((p) => p.vx === first.vx && p.vy === first.vy))
    throw RangeError("expected deforming pulse");
  // Work supplied to opening excludes both rigid modes. In particular an
  // off-centre hit cannot launch the whole donor or introduce a net couple.
  let mass = 0,
    x = 0,
    y = 0,
    px = 0,
    py = 0;
  for (const p of nodes) {
    mass += p.mass;
    x += p.mass * p.x;
    y += p.mass * p.y;
    px += p.mass * p.vx;
    py += p.mass * p.vy;
  }
  let inertia = 0,
    angular = 0;
  for (const p of nodes) {
    p.x -= x / mass;
    p.y -= y / mass;
    p.vx -= px / mass;
    p.vy -= py / mass;
    inertia += p.inertia + p.mass * (p.x * p.x + p.y * p.y);
    angular += p.mass * (p.x * p.vy - p.y * p.vx);
  }
  let energy = 0;
  for (const p of nodes) {
    p.spin = -angular / inertia;
    p.vx += (angular / inertia) * p.y;
    p.vy -= (angular / inertia) * p.x;
    energy +=
      (p.inertia * p.spin * p.spin) / 2 +
      (p.mass * (p.vx * p.vx + p.vy * p.vy)) / 2;
  }
  const scale = Math.sqrt(joules / energy);
  if (!(scale > 0 && Number.isFinite(scale)))
    throw RangeError("expected deforming pulse");
  for (const p of nodes) {
    p.vx *= scale;
    p.vy *= scale;
    p.spin *= scale;
  }
  return nodes;
}

type Node = ReturnType<typeof initialState>[number];

function link<S extends symbol>(
  wall: DivisionSeam<S>,
  a: Node,
  b: Node,
  thickness: number,
  density: number,
  law: CohesiveLaw,
) {
  const e = positive("Pa", law.modulus),
    strength = positive("Pa", law.strength),
    gc = positive("J/m²", law.fractureEnergy);
  const { start, end } = wall;
  const shear = positive("Pa", law.shearModulus) / e;
  const width = Math.hypot(end.x - start.x, end.y - start.y),
    area = thickness * width;
  const nx = (end.y - start.y) / width,
    ny = (start.x - end.x) / width;
  const mx = (start.x + end.x) / 2,
    my = (start.y + end.y) / 2;
  const ax = mx - a.centroid.x,
    ay = my - a.centroid.y,
    bx = mx - b.centroid.x,
    by = my - b.centroid.y;
  const x = b.x - a.x,
    y = b.y - a.y,
    length = Math.hypot(x, y);
  const k = (e * area) / length;
  const plateau = law.plasticOpening;
  const plastic = plateau === undefined ? 0 : positive("m", plateau);
  const onset = (length * strength) / e,
    limit = (2 * (gc - strength * plastic)) / strength;
  if (!(k > 0 && onset > 0 && limit > onset && Number.isFinite(k + limit)))
    throw RangeError(
      "resolve the cohesive opening with smaller cells or higher fracture energy",
    );
  const stiffness = k * Math.max(1, shear);
  // Divide each cell's finite store among its walls in proportion to
  // their lengths. A second crack front cannot claim the same share.
  a.bondedLength += width;
  b.bondedLength += width;
  const stored = law.storedEnergyDensity
    ? inUnit("J/m³", law.storedEnergyDensity)
    : 0;
  if (stored < 0) throw RangeError("expected nonnegative stored energy");
  const transit = Math.sqrt(density / e);
  a.radius = Math.max(a.radius, Math.hypot(ax, ay));
  b.radius = Math.max(b.radius, Math.hypot(bx, by));
  a.stiffness += stiffness;
  b.stiffness += stiffness;
  a.bending += stiffness * (ax * ax + ay * ay);
  b.bending += stiffness * (bx * bx + by * by);
  return {
    wall,
    a,
    b,
    nx,
    ny,
    ax,
    ay,
    bx,
    by,
    shear,
    k,
    onset,
    limit,
    plastic,
    force: strength * area,
    slip: 0,
    yielded: 0,
    softened: 0,
    work: gc * area,
    released: 0,
    reserve: (stored * width) / density,
    toA: transit * Math.hypot(ax, ay),
    toB: transit * Math.hypot(bx, by),
    peak: 0,
  };
}

type Link = ReturnType<typeof link>;

function spent(l: Link) {
  if (l.peak === l.limit) return l.work;
  const plastic = l.force * l.slip;
  return plastic + (l.work - l.force * l.plastic) * workFraction(l);
}

// A through rupture exposes the tensile core. Allow its release to
// travel via the adjacent centroids at the elastic wave speed. Stored
// strain pays only for fracture work, never a second launch impulse.
function release(l: Link, time: number) {
  const { a, b, toA, toB } = l;
  if (
    l.peak < l.limit &&
    l.reserve &&
    time >= Math.min(a.arrival + toA, b.arrival + toB)
  ) {
    const remaining = l.work - spent(l);
    if (
      l.reserve * (a.mass / a.bondedLength + b.mass / b.bondedLength) >=
      remaining
    ) {
      l.released = remaining;
      l.peak = l.limit;
    }
  }
  if (l.peak === l.limit) {
    a.arrival = Math.min(a.arrival, time + toA);
    b.arrival = Math.min(b.arrival, time + toB);
  }
}

// Apply the equal and opposite tractions at the common midpoint.
// Return true only on the step that consumes the last of this bond's work.
function transmit(l: ReturnType<typeof link>, time: number) {
  const { a, b, nx, ny, ax, ay, bx, by, shear, onset, limit } = l;
  const dx = b.dx - by * b.angle - a.dx + ay * a.angle;
  const dy = b.dy + bx * b.angle - a.dy - ax * a.angle;
  const normal = dx * nx + dy * ny,
    slide = dy * nx - dx * ny;
  const tension = Math.max(0, normal);
  const opening = Math.sqrt(tension * tension + shear * slide * slide);
  const intact = l.peak < limit;
  if (opening > l.peak + l.slip && intact) {
    if (l.plastic && opening > onset) {
      if (!l.yielded) l.yielded = time;
      l.slip = Math.min(l.plastic, opening - onset);
    }
    l.peak = Math.min(limit, opening - l.slip);
    if (!l.softened && opening > onset + l.plastic) l.softened = time;
  }
  if (intact) release(l, time);
  // The plastic opening is the new unloaded gap. Softening then
  // reduces the elastic secant. Closure still transmits compression.
  const elastic =
    l.peak <= onset
      ? 1
      : (onset * (limit - l.peak)) / (l.peak * (limit - onset));
  const remaining =
    l.slip === 0
      ? elastic
      : opening <= l.slip
        ? 0
        : elastic * (1 - l.slip / opening);
  const f = l.k * (Math.min(0, normal) + tension * remaining),
    t = l.k * shear * slide * remaining;
  const fx = nx * f - ny * t,
    fy = ny * f + nx * t;
  a.fx += fx;
  a.fy += fy;
  b.fx -= fx;
  b.fy -= fy;
  a.torque += ax * fy - ay * fx;
  b.torque -= bx * fy - by * fx;
  return intact && l.peak === limit;
}

function accelerate(p: Node, dt: number) {
  p.vx += (dt * p.fx) / p.mass;
  p.vy += (dt * p.fy) / p.mass;
  p.spin += (dt * p.torque) / p.inertia;
}

function impulse(nodes: Node[]) {
  let x = 0,
    y = 0,
    angular = 0,
    m = 0,
    cx = 0,
    cy = 0;
  for (const p of nodes) {
    m += p.mass;
    cx += p.mass * p.x;
    cy += p.mass * p.y;
    x += p.mass * p.vx;
    y += p.mass * p.vy;
    angular += p.inertia * p.spin + p.mass * (p.x * p.vy - p.y * p.vx);
  }
  return Object.freeze({ x, y, angular: angular - (cx * y - cy * x) / m });
}

function workFraction(l: ReturnType<typeof link>) {
  return Math.max(0, l.peak - l.onset) / (l.limit - l.onset);
}

function integrate<S extends symbol>(
  nodes: Node[],
  links: Array<ReturnType<typeof link<S>>>,
  seconds: number,
  subdivision: number,
) {
  // The maximum eigenvalue is bounded by four times the largest nodal
  // stiffness/mass. Subdivide further to resolve the softening envelope.
  const frequency = Math.sqrt(
    nodes.reduce(
      (max, n) => Math.max(max, n.stiffness / n.mass, n.bending / n.inertia),
      0,
    ),
  );
  const elasticStep = 0.1 / (frequency * subdivision);
  // Bound the change of the effective gap, too. A fast pulse can cross
  // the entire traction curve in a single elastically stable step.
  const gapStep =
    links.reduce(
      (smallest, l) =>
        Math.min(
          smallest,
          (l.limit + l.plastic) / Math.sqrt(Math.max(1, l.shear)),
        ),
      Infinity,
    ) /
    (48 * subdivision);
  function fastest() {
    let speed = 0;
    for (const p of nodes)
      speed = Math.max(
        speed,
        Math.sqrt(p.vx * p.vx + p.vy * p.vy) + Math.abs(p.spin) * p.radius,
      );
    return speed;
  }
  const cracks: Array<{
    readonly wall: DivisionSeam<S>;
    readonly seconds: number;
  }> = [];
  // Increasing the step at each turning point systematically adds work
  // to a vibrating sheet. Keep the tightest step reached during this pulse.
  let step = elasticStep;
  let time = 0;
  while (time < seconds) {
    step = Math.min(step, gapStep / fastest());
    const dt = Math.min(step, seconds - time);
    if (
      !(
        dt > 0 &&
        time + dt > time &&
        Number.isSafeInteger(Math.ceil((seconds - time) / dt))
      )
    )
      throw RangeError("unrepresentable pulse interval");
    time += dt;
    // Velocity Verlet. Half of each impulse acts on either side of the drift.
    for (const p of nodes) {
      accelerate(p, dt / 2);
      p.dx += dt * p.vx;
      p.dy += dt * p.vy;
      p.angle += dt * p.spin;
      p.fx = 0;
      p.fy = 0;
      p.torque = 0;
    }
    for (const l of links)
      if (transmit(l, time))
        cracks.push(Object.freeze({ wall: l.wall, seconds: time }));
    for (const p of nodes) accelerate(p, dt / 2);
  }
  const dissipatedJoules = links.reduce((sum, l) => sum + spent(l), 0);
  const releasedJoules = links.reduce((sum, l) => sum + l.released, 0);
  const kinetic = nodes.reduce(
    (sum, p) =>
      sum +
      (p.mass * (p.vx * p.vx + p.vy * p.vy) + p.inertia * p.spin * p.spin) / 2,
    0,
  );
  return { cracks, dissipatedJoules, releasedJoules, kinetic };
}

// Refine on the same captured input, without invoking author callbacks again.
// Irreversible work is a hard bound. Allow a small integration error only
// in the remaining kinetic energy before projecting it onto rigid pieces.
function solve<S extends symbol>(
  cells: Node[],
  walls: Array<ReturnType<typeof link<S>>>,
  seconds: number,
  joules: number,
) {
  for (let subdivision = 1; subdivision <= 256; subdivision *= 2) {
    const nodes = cells.map((p) => ({ ...p }));
    const byId = new Map(nodes.map((p) => [p.id, p]));
    const links = walls.map((w) => ({
      ...w,
      a: byId.get(w.a.id)!,
      b: byId.get(w.b.id)!,
    }));
    const { cracks, dissipatedJoules, releasedJoules, kinetic } = integrate(
      nodes,
      links,
      seconds,
      subdivision,
    );
    if (
      dissipatedJoules <= joules + releasedJoules &&
      kinetic + dissipatedJoules <= joules * 1.001 + releasedJoules
    )
      return { cracks, dissipatedJoules, releasedJoules, links, byId };
  }
  throw RangeError("could not resolve the pulse within its energy budget");
}

/** Small-strain cohesive lattice, one pulse from rest, with free edges.
 * Geometry is in metres. Motion is expressed in the undeformed sheet axes. */
export function propagateFracture<S extends symbol>(
  mesh: Division<S>,
  sheet: CohesiveSheet<NoInfer<S>>,
  pulse: OpeningPulse<NoInfer<S>>,
) {
  Division.require(mesh);
  const thickness = positive("m", sheet.thickness);
  const seconds = positive("s", pulse.duration);
  const joules = positive("J", pulse.energy);
  const nodes = initialState(
    mesh,
    surfaceDensity(sheet, sheet.thickness),
    pulse.profile,
    joules,
  );
  const cells = new Map(nodes.map((n) => [n.id, n]));
  if (
    connectedRegions({ regions: cells.keys(), bonds: mesh.seams }).length !== 1
  )
    throw RangeError("expected a connected sheet");
  const material = sheet.material;
  const density = positive("kg/m³", sheet.density);
  const walls = mesh.seams.map((wall) =>
    link(
      wall,
      cells.get(wall.a)!,
      cells.get(wall.b)!,
      thickness,
      density,
      typeof material === "function" ? material(wall) : material,
    ),
  );
  const { cracks, dissipatedJoules, releasedJoules, links, byId } = solve(
    nodes,
    walls,
    seconds,
    joules,
  );
  const split = Division.separated(
    mesh,
    new Set(cracks.map(({ wall }) => wall.key)),
  );
  const separation: SheetSeparation<S> | undefined =
    split &&
    Object.freeze({
      division: split.division,
      motion: Object.freeze(
        split.members.map(({ id, cells }) =>
          Object.freeze({
            id,
            ...impulse(cells.map((key) => byId.get(key)!)),
          }),
        ),
      ),
    });
  return Object.freeze({
    cracks: Object.freeze(cracks),
    // [LAW:one-source-of-truth] These walls have expended some fracture
    // work but still carry traction. They are not open cracks.
    softening: Object.freeze(
      links
        .filter((l) => l.softened && l.peak < l.limit)
        .map((l) =>
          Object.freeze({
            wall: l.wall,
            seconds: l.softened,
            fraction: workFraction(l),
          }),
        ),
    ),
    yielding: Object.freeze(
      links
        .filter((l) => l.slip > 0)
        .map((l) =>
          Object.freeze({
            wall: l.wall,
            seconds: l.yielded,
            permanentOpening: l.slip,
            fraction: l.slip / l.plastic,
          }),
        ),
    ),
    dissipatedJoules,
    releasedJoules,
    separation,
  });
}
