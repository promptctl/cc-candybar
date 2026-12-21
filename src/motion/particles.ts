import { add, difference, rotate, scale, type Point } from "./geometry.js";
import { siteAt, type BodyState } from "./loads.js";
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
export function readLaunch({
  material,
  ink,
  offset,
  velocity,
}: Launch): Launch {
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
  return {
    material: Object.freeze({ mass, area, coefficient }),
    ink: Object.freeze({ length, width, hue }),
    offset: { ...offset },
    velocity: { ...velocity },
  };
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

function inside(extent: Point, x: number, y: number) {
  return x >= 0 && x < extent.x && y >= 0 && y < extent.y;
}

// [LAW:single-enforcer] Retire at the actual viewport edge, including
// the last fraction of a gas cell. Starting points are always inside.
function departure(extent: Point, a: Point, b: Point) {
  let at = Infinity;
  for (const k of ["x", "y"] as const) {
    if (b[k] < 0) at = Math.min(at, a[k] / (a[k] - b[k]));
    if (b[k] >= extent[k])
      at = Math.min(at, (extent[k] - a[k]) / (b[k] - a[k]));
  }
  return at;
}

const gravity = 9.81;
const stride = 4;
type Stock = Pick<Launch, "material" | "ink">;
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
  impacts.sort(
    (a, b) =>
      a.at - b.at ||
      a.body.order - b.body.order ||
      a.local.x - b.local.x ||
      a.local.y - b.local.y ||
      a.mass - b.mass ||
      a.velocity.x - b.velocity.x ||
      a.velocity.y - b.velocity.y,
  );
  for (const impact of impacts) impact.owner.collect(impact);
}

// [LAW:carrying-cost] Four scalars per live point. Only the active prefix
// is read or copied. Compact survivors in place in original emission order.
export class Population {
  private stock: Stock[] = [];
  private path = new Float64Array(0);
  private forces = new Float64Array(0);
  private launched = flux();
  private departed = flux();
  private collected = 0;
  private gravityImpulse = 0;
  private airImpulse = zero();
  private solidImpulse = zero();
  private work = { gravity: 0, air: 0, contact: 0 };

  get count() {
    return this.stock.length;
  }

  emit(extent: Point, origin: Point | BodyState, items: readonly Launch[]) {
    const size = this.count + items.length;
    if (size * stride > this.path.length) {
      const capacity = Math.max(size, (2 * this.path.length) / stride);
      const path = new Float64Array(capacity * stride);
      path.set(this.path);
      this.path = path;
      this.forces = new Float64Array(2 * capacity);
    }
    for (const { offset, velocity, material, ink } of items) {
      const site =
        "center" in origin
          ? siteAt(origin, offset)
          : { point: add(origin, offset), speed: zero() };
      const v =
        "center" in origin
          ? add(site.speed, rotate(velocity, origin.angle))
          : velocity;
      this.launched.record(material.mass, v);
      const { x, y } = site.point;
      if (!inside(extent, x, y)) {
        this.departed.record(material.mass, v);
        continue;
      }
      this.write(this.count, { material, ink }, x, y, v.x, v.y);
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
      if (inside(extent, x, y)) this.write(next++, item, x, y, u, v);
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
      const dx = this.forces[i * 2]! * dt,
        dy = this.forces[i * 2 + 1]! * dt;
      const v = {
        x: before.x + dx / mass,
        y: before.y + dy / mass + gravity * dt,
      };
      const b = add(a, scale(v, dt));
      this.airImpulse.x += dx;
      this.airImpulse.y += dy;
      const down = mass * gravity * dt;
      this.gravityImpulse += down;
      // Impulse times midpoint speed gives the exact work of this kick.
      this.work.air += (dx * (before.x + v.x) + dy * (before.y + v.y)) / 2;
      this.work.gravity += (down * (before.y + v.y)) / 2;
      let first = departure(extent, a, b);
      let hit: { body: Collector; local: Point } | undefined;
      for (const body of solids) {
        const touch = sweep(body, a, b);
        if (touch && touch.at < first) {
          first = touch.at;
          hit = { body, local: touch.local };
        }
      }
      if (hit) {
        impacts.push({
          at: first,
          body: hit.body,
          local: hit.local,
          velocity: v,
          mass,
          owner: this,
        });
      } else if (first !== Infinity) this.departed.record(mass, v);
      else this.write(next++, item, b.x, b.y, v.x, v.y);
    }
    this.stock.length = next;
  }

  collect({ body, local, velocity, mass }: Impact) {
    const impulse = body.take(local, velocity, mass);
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
