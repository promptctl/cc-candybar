import { add, difference, rotate, scale, type Point } from "./geometry.js";
import { siteAt, type Kinematics } from "./loads.js";
import type { AirGrid } from "./air-grid.js";
import { drag } from "./exposure.js";
import { sweep, type Collector } from "./sweep.js";

export type Grain = Readonly<{
  /** Kilograms, projected square metres, dimensionless drag coefficient. */
  mass: number;
  area: number;
  coefficient: number;
}>;

export type Mark = Readonly<{
  /** OKLCH hue in degrees, length and width in metres. */
  hue: number;
  length: number;
  width: number;
}>;

export type Launch = Readonly<{
  material: Grain;
  ink: Mark;
  /** Metres and m/s in the nozzle's frame. */
  offset: Point;
  velocity: Point;
}>;

// [LAW:parse-dont-validate] Admit the whole occurrence before committing
// any of its grains. The application can edit its next launch immediately.
type Stock = Pick<Launch, "material" | "ink">;
export type Burst = ReturnType<typeof readBurst>;
export function readBurst(items: readonly Launch[]) {
  // Reuse the admitted material and ink for all identical entries in
  // this burst. Only initial coordinates vary across those entries.
  const stock = new Map<Grain, Map<Mark, Stock>>();
  return Array.from(items, ({ material, ink, offset, velocity }) => {
    const { mass, area, coefficient } = material;
    const { length, width, hue } = ink;
    if (
      !(mass > 0 && area > 0 && coefficient >= 0 && length > 0 && width > 0) ||
      ![
        mass,
        area,
        coefficient,
        width,
        length,
        hue,
        offset.x,
        offset.y,
        velocity.x,
        velocity.y,
      ].every(Number.isFinite)
    )
      throw new RangeError(
        "Expected finite launch values, positive mass, area and mark dimensions, and nonnegative drag",
      );
    let styles = stock.get(material);
    if (!styles) stock.set(material, (styles = new Map()));
    let item = styles.get(ink);
    if (!item)
      styles.set(
        ink,
        (item = {
          material: Object.freeze({ mass, area, coefficient }),
          ink: Object.freeze({ length, width, hue }),
        }),
      );
    return {
      item,
      offset: { x: offset.x, y: offset.y },
      velocity: { x: velocity.x, y: velocity.y },
    };
  });
}

interface Flux {
  readonly count: number;
  readonly mass: number;
  readonly momentum: Point;
  readonly kinetic: number;
}
export interface ParticleSample {
  readonly count: number;
  readonly launched: Flux;
  readonly departed: Flux;
  readonly collected: number;
  /** How many launches started beyond the view in the latest burst. */
  readonly lastOutside: number;
  /** N·s from gravity, from the gas and given to collectors. */
  readonly gravityImpulse: number;
  readonly airImpulse: Point;
  readonly solidImpulse: Point;
  /** Signed work on the population in joules, including the capture loss. */
  readonly work: Readonly<{ gravity: number; air: number; contact: number }>;
  visit(
    read: (
      x: number,
      y: number,
      vx: number,
      vy: number,
      material: Grain,
      ink: Mark,
    ) => void,
  ): void;
}

const kinetic = (m: number, v: Point) => 0.5 * m * (v.x * v.x + v.y * v.y);
const zero = () => ({ x: 0, y: 0 });

function flux() {
  let count = 0,
    mass = 0,
    energy = 0;
  const momentum = zero();
  return {
    record(m: number, v: Point) {
      count++;
      mass += m;
      energy += kinetic(m, v);
      momentum.x += m * v.x;
      momentum.y += m * v.y;
    },
    read: (): Flux => ({
      count,
      mass,
      kinetic: energy,
      momentum: { ...momentum },
    }),
  };
}

// [LAW:single-enforcer] One half-open domain for admission, cropping
// and crossings, even where it cuts through a gas cell.
function exit(extent: Point, end: Point, start?: Point) {
  let at = Infinity;
  for (const k of ["x", "y"] as const) {
    if (end[k] >= 0 && end[k] < extent[k]) continue;
    if (!start) return 0;
    const edge = end[k] < 0 ? 0 : extent[k];
    at = Math.min(at, (edge - start[k]) / (end[k] - start[k]));
  }
  return at === Infinity ? undefined : at;
}

type Crossing =
  | { kind: "exit"; at: number }
  | { kind: "hit"; at: number; body: Collector; local: Point };
function crossing(
  extent: Point,
  from: Point,
  to: Point,
  solids: readonly Collector[],
) {
  const edge = exit(extent, to, from);
  let first: Crossing | undefined =
    edge === undefined ? undefined : { kind: "exit", at: edge };
  for (const body of solids) {
    const touch = sweep(body, from, to);
    if (touch && (!first || touch.at < first.at))
      first = { kind: "hit", body, ...touch };
  }
  return first;
}

const gravity = 9.81;
const stride = 4;
export interface Impact {
  at: number;
  body: Collector;
  local: Point;
  velocity: Point;
  mass: number;
  owner: Population;
}

// [LAW:no-ambient-temporal-coupling] One collector can intercept particles
// from different media. Resolve in flight order, breaking simultaneous ties
// by the physical inputs, independent of emitter and medium registration.
export function collect(impacts: Impact[]) {
  function order(a: Impact, b: Impact) {
    return (
      a.at - b.at ||
      a.body.order - b.body.order ||
      a.local.x - b.local.x ||
      a.local.y - b.local.y ||
      a.mass - b.mass ||
      a.velocity.x - b.velocity.x ||
      a.velocity.y - b.velocity.y
    );
  }
  impacts.sort(order);
  for (let i = 0; i < impacts.length; ) {
    const hit = impacts[i]!;
    let end = i + 1;
    // Coincident identical grains share one impact in proportion to mass.
    while (end < impacts.length && order(hit, impacts[end]!) === 0) end++;
    const count = end - i;
    const impulse = scale(
      hit.body.take(hit.local, hit.velocity, count * hit.mass),
      1 / count,
    );
    while (i < end) {
      const { owner, velocity, mass } = impacts[i++]!;
      owner.collect(velocity, mass, impulse);
    }
  }
}

// [LAW:carrying-cost] Share stock within each burst. Only the active prefix
// is read or copied. Compact survivors in place in original emission order.
export class Population {
  private stock: Stock[] = [];
  private path = new Float64Array(0);
  private forces = new Float64Array(0);
  private launched = flux();
  private departed = flux();
  private collected = 0;
  private lastOutside = 0;
  private gravityImpulse = 0;
  private airImpulse = zero();
  private solidImpulse = zero();
  private work = { gravity: 0, air: 0, contact: 0 };

  get count() {
    return this.stock.length;
  }

  emit(extent: Point, origin: Kinematics, items: Burst) {
    this.lastOutside = 0;
    const size = this.count + items.length;
    if (size * stride > this.path.length) {
      const capacity = Math.max(size, (2 * this.path.length) / stride);
      const path = new Float64Array(capacity * stride);
      path.set(this.path);
      this.path = path;
      this.forces = new Float64Array(2 * capacity);
    }
    for (const { item, offset, velocity } of items) {
      const site = siteAt(origin, offset);
      const v = add(site.speed, rotate(velocity, origin.angle));
      const m = item.material.mass;
      this.launched.record(m, v);
      if (exit(extent, site.point) !== undefined) {
        this.lastOutside++;
        this.departed.record(m, v);
      } else this.write(this.count, item, site.point.x, site.point.y, v.x, v.y);
    }
  }

  private write(
    i: number,
    item: Stock,
    x: number,
    y: number,
    vx: number,
    vy: number,
  ) {
    this.stock[i] = item;
    const k = i * stride;
    this.path[k] = x;
    this.path[k + 1] = y;
    this.path[k + 2] = vx;
    this.path[k + 3] = vy;
  }

  crop(extent: Point) {
    let next = 0;
    for (let i = 0; i < this.count; i++) {
      const k = i * stride,
        x = this.path[k]!,
        y = this.path[k + 1]!;
      const item = this.stock[i]!,
        u = this.path[k + 2]!,
        v = this.path[k + 3]!;
      if (exit(extent, { x, y }) === undefined)
        this.write(next++, item, x, y, u, v);
      else this.departed.record(item.material.mass, { x: u, y: v });
    }
    this.stock.length = next;
  }

  prepare(grid: AirGrid) {
    let damping = 0,
      travel = 0;
    for (let i = 0; i < this.count; i++) {
      const k = i * stride;
      const { mass, area, coefficient } = this.stock[i]!.material;
      const point = { x: this.path[k]!, y: this.path[k + 1]! };
      const speed = { x: this.path[k + 2]!, y: this.path[k + 3]! };
      const air = grid.sample(point)!;
      // [LAW:one-source-of-truth] This deposit also contributes to the
      // receiving cells' assembled damping rate before choosing a step.
      const load = drag(grid, air, speed, area, coefficient);
      this.forces[i * 2] = load.force.x;
      this.forces[i * 2 + 1] = load.force.y;
      damping = Math.max(damping, load.k / mass);
      travel = Math.max(travel, Math.hypot(speed.x, speed.y));
    }
    return { damping, travel: (2 * travel) / grid.spacing };
  }

  advance(
    grid: AirGrid,
    dt: number,
    extent: Point,
    solids: readonly Collector[],
    impacts: Impact[],
  ) {
    let next = 0;
    for (let i = 0; i < this.count; i++) {
      const k = i * stride;
      const item = this.stock[i]!,
        mass = item.material.mass;
      const a = { x: this.path[k]!, y: this.path[k + 1]! };
      const before = { x: this.path[k + 2]!, y: this.path[k + 3]! };
      // Drift, then kick. Until the first crossing the velocity field
      // and drag sample are the ones read at the interval boundary.
      const b = add(a, scale(before, dt));
      const cross = crossing(extent, a, b, solids);
      const part = cross?.at ?? 1;
      const elapsed = dt * part;
      const fx = this.forces[i * 2]!,
        fy = this.forces[i * 2 + 1]!;
      if (part < 1) {
        // [LAW:one-source-of-truth] Discount exactly the unused fraction
        // of the provisional deposit before the gas takes its step.
        grid.exchange(
          grid.sample(a)!,
          { x: fx * (part - 1), y: fy * (part - 1) },
          0,
        );
      }
      const dx = fx * elapsed,
        dy = fy * elapsed;
      const v = {
        x: before.x + dx / mass,
        y: before.y + dy / mass + gravity * elapsed,
      };
      this.airImpulse.x += dx;
      this.airImpulse.y += dy;
      const down = mass * gravity * elapsed;
      this.gravityImpulse += down;
      // Impulse times midpoint speed gives the exact work of this kick.
      this.work.air += (dx * (before.x + v.x) + dy * (before.y + v.y)) / 2;
      this.work.gravity += (down * (before.y + v.y)) / 2;
      if (!cross) this.write(next++, item, b.x, b.y, v.x, v.y);
      else if (cross.kind === "exit") this.departed.record(mass, v);
      else
        impacts.push({
          at: cross.at,
          body: cross.body,
          local: cross.local,
          mass,
          velocity: v,
          owner: this,
        });
    }
    this.stock.length = next;
  }

  collect(velocity: Point, mass: number, impulse: Point) {
    this.solidImpulse = add(this.solidImpulse, impulse);
    const atExit = difference(velocity, scale(impulse, 1 / mass));
    this.work.contact += kinetic(mass, atExit) - kinetic(mass, velocity);
    this.departed.record(mass, atExit);
    this.collected++;
  }

  snapshot(): ParticleSample {
    const stock = this.stock.slice(),
      path = this.path.slice(0, this.count * stride);
    return {
      count: stock.length,
      launched: this.launched.read(),
      departed: this.departed.read(),
      collected: this.collected,
      lastOutside: this.lastOutside,
      gravityImpulse: this.gravityImpulse,
      airImpulse: { ...this.airImpulse },
      solidImpulse: { ...this.solidImpulse },
      work: { ...this.work },
      visit(read) {
        for (let i = 0; i < stock.length; i++) {
          const k = i * stride,
            { material, ink } = stock[i]!;
          read(
            path[k]!,
            path[k + 1]!,
            path[k + 2]!,
            path[k + 3]!,
            material,
            ink,
          );
        }
      },
    };
  }
}
