import { add, scale, type Point } from "./geometry.js";

// [LAW:one-source-of-truth] A shallow isothermal gas, in SI units. Pressure
// differences follow dp = c² dρ. Its wave speed sets the material's
// compressibility, independent of the device scale or display cadence.
const spacing = 0.04,
  depth = 0.16,
  density = 1.2,
  sound = 2.5;
const volume = spacing * spacing * depth,
  ambient = density * volume;
const zero = { x: 0, y: 0 };

class Cells {
  readonly mass: Float64Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
  constructor(
    readonly columns: number,
    readonly rows: number,
  ) {
    // The last slot is the open ambient reservoir on every face.
    const size = columns * rows + 1;
    this.mass = new Float64Array(size).fill(ambient);
    this.x = new Float64Array(size);
    this.y = new Float64Array(size);
  }
  copyFrom(other: Cells) {
    this.mass.set(other.mass);
    this.x.set(other.x);
    this.y.set(other.y);
    return this;
  }
}

interface Weight {
  index: number;
  weight: number;
}
export interface Wind {
  readonly velocity: Point;
  readonly density: number;
}
export interface Probe extends Wind {
  readonly stencil: readonly Weight[];
}

// [LAW:composability] Sampling and spreading share a normalized stencil.
// A boundary point uses only the cells inside the open domain.
function probe(cells: Cells, at: Point): Probe | undefined {
  const { columns, rows } = cells;
  if (
    at.x < 0 ||
    at.y < 0 ||
    at.x >= columns * spacing ||
    at.y >= rows * spacing
  )
    return;
  const x = Math.min(columns - 1, Math.max(0, at.x / spacing - 0.5));
  const y = Math.min(rows - 1, Math.max(0, at.y / spacing - 0.5));
  const i = Math.floor(x),
    j = Math.floor(y);
  const dx = x - i,
    dy = y - j;
  const stencil: Weight[] = [];
  let u = 0,
    v = 0,
    rho = 0;
  function take(index: number, weight: number) {
    if (!weight) return;
    const mass = cells.mass[index]!;
    u += (weight * cells.x[index]!) / mass;
    v += (weight * cells.y[index]!) / mass;
    rho += (weight * mass) / volume;
    stencil.push({ index, weight });
  }
  const origin = j * columns + i;
  take(origin, (1 - dx) * (1 - dy));
  take(origin + 1, dx * (1 - dy));
  take(origin + columns, (1 - dx) * dy);
  take(origin + columns + 1, dx * dy);
  return { stencil, velocity: { x: u, y: v }, density: rho };
}

export interface GasSample {
  readonly spacing: number;
  readonly depth: number;
  readonly columns: number;
  readonly rows: number;
  readonly mass: number;
  readonly momentum: Point;
  /** Impulse delivered to the gas by external sources, in N·s. */
  readonly input: Point;
  /** Work done by the external sources on the gas, in joules. */
  readonly sourceWork: number;
  /** Impulse delivered by the gas to participating material. */
  readonly delivered: Point;
  /** Net outward flux, including matter removed or added on resize. */
  readonly exported: Point;
  readonly exportedMass: number;
  /** Powered sources missing this field on the last interval. */
  readonly outsideSources: number;
  /** Visit cell centers in metres and velocities in m/s without allocating per cell. */
  visit(read: (x: number, y: number, u: number, v: number) => void): void;
  at(point: Point): Wind | undefined;
}

function total(values: Float64Array) {
  let sum = 0;
  for (let i = 0; i < values.length - 1; i++) sum += values[i]!;
  return sum;
}

// [LAW:one-source-of-truth] One Rusanov flux per face. Transfer the
// identical mass and impulse out of one cell and into its neighbor.
// Ambient pressure cancels, so only the excess pressure crosses a face.
function transport(old: Cells, next: Cells, dt: number) {
  next.copyFrom(old);
  const { mass, x, y, columns: w, rows: h } = old;
  const outside = w * h,
    half = dt / (2 * spacing);
  function face(a: number, b: number, horizontal: boolean) {
    const ma = mass[a]!,
      mb = mass[b]!;
    const p = horizontal ? x : y;
    const u = p[a]! / ma,
      v = p[b]! / mb;
    const speed = sound + Math.max(Math.abs(u), Math.abs(v));
    const pressure = sound * sound * (ma + mb - 2 * ambient);
    const dm = half * (p[a]! + p[b]! + speed * (ma - mb));
    const dx =
      half *
      (u * x[a]! +
        v * x[b]! +
        speed * (x[a]! - x[b]!) +
        (horizontal ? pressure : 0));
    const dy =
      half *
      (u * y[a]! +
        v * y[b]! +
        speed * (y[a]! - y[b]!) +
        (horizontal ? 0 : pressure));
    next.mass[a]! -= dm;
    next.mass[b]! += dm;
    next.x[a]! -= dx;
    next.x[b]! += dx;
    next.y[a]! -= dy;
    next.y[b]! += dy;
  }
  for (let j = 0; j < h; j++) {
    const start = j * w;
    face(outside, start, true);
    for (let i = start; i < start + w - 1; i++) face(i, i + 1, true);
    face(start + w - 1, outside, true);
  }
  for (let i = 0; i < w; i++) {
    face(outside, i, false);
    for (let j = i; j < outside - w; j += w) face(j, j + w, false);
    face(outside - w + i, outside, false);
  }
}

export class AirGrid {
  readonly spacing = spacing;
  readonly depth = depth;
  private old = new Cells(0, 0);
  private next = new Cells(0, 0);
  private fx = new Float64Array(0);
  private fy = new Float64Array(0);
  private damping = new Float64Array(0);
  private force = zero;
  private reaction = zero;
  private input = zero;
  private delivered = zero;
  private exported = zero;
  private exportedMass = 0;
  private speed = 0;
  private rate = 0;
  private sources: Array<{ point: Point; force: Point; initial: Point }> = [];
  private sourceWork = 0;
  quiet = true;

  constructor(size: Point) {
    this.resize(size);
    // The initial fill, even for a measured empty view, is the reference.
    this.exportedMass = 0;
  }

  resize(size: Point) {
    const w = Math.ceil(size.x / spacing),
      h = Math.ceil(size.y / spacing);
    const old = this.old;
    if (w === old.columns && h === old.rows) return false;
    const fresh = new Cells(w, h);
    for (let j = 0; j < Math.min(h, old.rows); j++) {
      for (let i = 0; i < Math.min(w, old.columns); i++) {
        const a = j * old.columns + i,
          b = j * w + i;
        fresh.mass[b] = old.mass[a]!;
        fresh.x[b] = old.x[a]!;
        fresh.y[b] = old.y[a]!;
      }
    }
    this.exported = add(this.exported, {
      x: total(old.x) - total(fresh.x),
      y: total(old.y) - total(fresh.y),
    });
    this.exportedMass += total(old.mass) - total(fresh.mass);
    this.old = fresh;
    this.next = new Cells(w, h);
    this.fx = new Float64Array(w * h);
    this.fy = new Float64Array(w * h);
    this.damping = new Float64Array(w * h);
    return true;
  }

  sample(point: Point) {
    return probe(this.old, point);
  }

  // [LAW:dataflow-not-control-flow] Accumulate loads on the old cells.
  // No participant can read another's partial update in this interval.
  begin() {
    this.fx.fill(0);
    this.fy.fill(0);
    this.damping.fill(0);
    this.force = zero;
    this.sources.length = 0;
    this.reaction = zero;
    this.rate = 0;
  }
  private spread(site: Probe, force: Point, k: number) {
    for (const { index, weight } of site.stencil) {
      this.fx[index]! += weight * force.x;
      this.fy[index]! += weight * force.y;
      this.damping[index]! += weight * k;
      this.rate = Math.max(
        this.rate,
        this.damping[index]! / this.old.mass[index]!,
      );
    }
  }
  supply(point: Point, force: Point) {
    const site = this.sample(point);
    if (!site) return false;
    this.spread(site, force, 0);
    this.sources.push({ point, force, initial: site.velocity });
    this.force = add(this.force, force);
    return true;
  }
  exchange(site: Probe, load: Point, k: number) {
    this.spread(site, scale(load, -1), k);
    this.reaction = add(this.reaction, load);
  }
  get frequency() {
    // Courant bound on both axes plus every drag on the receiving cells.
    return (2 * (sound + this.speed)) / spacing + this.rate;
  }

  advance(dt: number) {
    const n = this.fx.length;
    if (!n) {
      this.speed = 0;
      this.quiet = true;
      return;
    }
    const old = this.old,
      next = this.next;
    transport(old, next, dt);
    this.exported = add(this.exported, { x: next.x[n]!, y: next.y[n]! });
    this.exportedMass += next.mass[n]! - ambient;
    next.mass[n] = ambient;
    next.x[n] = next.y[n] = 0;
    this.input = add(this.input, scale(this.force, dt));
    this.delivered = add(this.delivered, scale(this.reaction, dt));
    let fastest = 0,
      pressure = 0;
    for (let i = 0; i < n; i++) {
      const mass = next.mass[i]!;
      if (!(mass > 0)) throw Error("Nonpositive air mass");
      next.x[i]! += dt * this.fx[i]!;
      next.y[i]! += dt * this.fy[i]!;
      fastest = Math.max(
        fastest,
        Math.abs(next.x[i]!) / mass,
        Math.abs(next.y[i]!) / mass,
      );
      pressure = Math.max(pressure, Math.abs(mass - ambient) / ambient);
    }
    if (!Number.isFinite(fastest)) throw Error("Nonfinite air velocity");
    this.old = next;
    this.next = old;
    this.speed = fastest;
    // [LAW:one-source-of-truth] Use the same source sites and interpolation
    // for midpoint work. A fixed thrust can do different work under load.
    for (const { point, force, initial } of this.sources) {
      const end = this.sample(point)!.velocity;
      this.sourceWork +=
        (dt * (force.x * (initial.x + end.x) + force.y * (initial.y + end.y))) /
        2;
    }
    this.quiet =
      !this.sources.length && fastest < 0.001 && sound * pressure < 0.001;
  }

  snapshot(outsideSources: number): GasSample {
    // [LAW:one-source-of-truth] An accepted sample survives both rotating
    // buffers, later resizes and even a presentation failure.
    const { columns, rows } = this.old;
    const cells = new Cells(columns, rows).copyFrom(this.old);
    return {
      spacing,
      depth,
      columns,
      rows,
      mass: total(cells.mass),
      momentum: { x: total(cells.x), y: total(cells.y) },
      input: { ...this.input },
      sourceWork: this.sourceWork,
      delivered: { ...this.delivered },
      exported: { ...this.exported },
      exportedMass: this.exportedMass,
      outsideSources,
      visit(read) {
        for (let j = 0; j < rows; j++)
          for (let i = 0; i < columns; i++) {
            const k = j * columns + i;
            read(
              (i + 0.5) * spacing,
              (j + 0.5) * spacing,
              cells.x[k]! / cells.mass[k]!,
              cells.y[k]! / cells.mass[k]!,
            );
          }
      },
      at: (at) => probe(cells, at),
    };
  }
}
