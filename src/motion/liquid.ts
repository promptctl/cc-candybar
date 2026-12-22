import { add, dot, difference, rotate, scale, type Point } from "./geometry.js";
import { gravity, restitution, type BodyState } from "./loads.js";

// [LAW:one-source-of-truth] The physical chamber does not stretch when
// the host fits a different label. All lengths in metres, mass in kg.
const length = 0.3,
  height = 0.05,
  density = 1000;
const columns = 20,
  dx = length / columns;
const resistance = 6; // linear wall friction in s⁻¹
export const fillLevel = Symbol("fill");
declare const fractionUnit: unique symbol, capacityUnit: unique symbol;
export type Fraction = number & { readonly [fractionUnit]: true };
export type Capacity = Readonly<{
  mass: number;
  breadth: number;
  [capacityUnit]: true;
}>;
export function fraction(fill: number) {
  if (typeof fill !== "number" || !(fill >= 0 && fill <= 1))
    throw new RangeError("Expected a fill fraction from 0 to 1");
  return fill as Fraction;
}

export function capacity(breadth: number, dry: number) {
  if (!Number.isFinite(breadth) || breadth <= 0)
    throw new RangeError("Expected a positive tank breadth in metres");
  const mass = length * height * density * breadth;
  // [LAW:verifiable-goals] Rapier stops the loaded mass before the
  // relative-flow correction. At restitution e, a passive arrest needs
  // mobile mass / immobile mass <= (1-e)/(1+e). Use the entire capacity
  // against the dry mass, leaving both wall half cells as margin.
  const minimumDry = (mass * (1 + restitution)) / (1 - restitution);
  if (!(dry >= minimumDry))
    throw new RangeError(
      "This tank needs a dry mass of at least " + minimumDry + " kg",
    );
  return { mass, breadth } as Capacity;
}

export interface LiquidSample {
  readonly fill: number;
  readonly mass: number;
  readonly length: number;
  readonly breadth: number;
  readonly height: number;
  /** The lower of the two long walls in local coordinates. */
  readonly floor: "bottom" | "top";
  /** Metres inward from the floor, from local left to local right. */
  readonly depths: readonly number[];
  /** Axial m/s relative to the shell. Includes both sealed wall faces. */
  readonly velocities: readonly number[];
}

// [LAW:one-source-of-truth] Both renderers see the same cross section.
// Linear interpolation between centres and constant half cells at the
// walls preserve its area. x is a fraction, depth is in metres.
export function waterline({ depths }: LiquidSample) {
  const n = depths.length;
  return [
    { x: 0, depth: depths[0]! },
    ...depths.map((depth, i) => ({ x: (i + 0.5) / n, depth })),
    { x: 1, depth: depths[n - 1]! },
  ];
}

export const tankAxis = (angle: number) => rotate({ x: 1, y: 0 }, angle);

// [LAW:types-are-the-program] Only a partially filled vessel has mobile
// faces. Fill changes are the sole boundary between that state and a
// rigid payload. Zero mass also has a gauge while attached.
export function tank(full: Capacity, fill: Fraction, prior?: LiquidSample) {
  const mass = full.mass * fill;
  const breadth = full.breadth;
  const surface =
    fill > 0 && fill < 1 ? new Surface(mass, fill, breadth, prior) : undefined;
  const water = surface ?? new Columns(mass, fill, breadth);
  return { mass, fill, surface, snapshot: (angle = 0) => water.read(angle) };
}
export type Tank = ReturnType<typeof tank>;

// [LAW:decomposition] Linear staggered shallow water. Each interior face
// carries one cell's mean water mass. Two half cells ride on the walls.
class Columns {
  protected readonly depths = new Float64Array(columns);
  protected readonly velocity = new Float64Array(columns + 1);
  protected picture?: LiquidSample;

  protected readonly meanDepth: number;
  constructor(
    private readonly mass: number,
    private readonly fill: Fraction,
    private readonly breadth: number,
  ) {
    this.meanDepth = height * fill;
    this.depths.fill(this.meanDepth);
  }
  read(angle: number): LiquidSample {
    const floor = Math.cos(angle) < 0 ? "top" : "bottom";
    if (this.picture?.floor !== floor)
      this.picture = Object.freeze({
        fill: this.fill,
        mass: this.mass,
        breadth: this.breadth,
        length,
        height,
        floor,
        depths: Object.freeze(Array.from(this.depths)),
        velocities: Object.freeze(Array.from(this.velocity)),
      });
    return this.picture;
  }
}

class Surface extends Columns {
  private readonly trial = new Float64Array(columns + 1);
  private readonly lower = new Float64Array(columns + 1);
  private readonly upper = new Float64Array(columns + 1);
  private readonly driven = new Float64Array(columns + 1);
  readonly rate: number;
  private readonly mobile: number;
  private readonly faceMass: number;

  constructor(
    mass: number,
    fill: Fraction,
    breadth: number,
    prior?: LiquidSample,
  ) {
    super(mass, fill, breadth);
    this.faceMass = mass / columns;
    this.mobile = this.faceMass * (columns - 1);
    // Half a cell per shared interval for the pressure wave.
    this.rate = (2 * Math.sqrt(gravity * this.meanDepth)) / dx;
    if (!prior) return;
    // [LAW:composability] Fill available space at shell velocity and
    // dilute the relative flow. A proportional drain retains face velocity.
    const adding = fill > prior.fill;
    const share = adding
      ? (fill - prior.fill) / (1 - prior.fill)
      : fill / prior.fill;
    const dilution = adding ? prior.fill / fill : 1;
    for (let i = 0; i < columns; i++) {
      const h = prior.depths[i]!;
      this.depths[i] = adding ? h + share * (height - h) : h * share;
      this.velocity[i] = prior.velocities[i]! * dilution;
    }
  }
  get momentum() {
    let sum = 0;
    for (let i = 1; i < columns; i++) sum += this.velocity[i]!;
    return sum * this.faceMass;
  }

  // [LAW:no-ambient-temporal-coupling] A push can be followed by a fill
  // at the very same time. Solve M ΔV + Δq = I at zero elapsed time.
  push({ mass, angle }: BodyState, impulse: Point) {
    const e = tankAxis(angle);
    const delta = dot(impulse, e) / (mass - this.mobile);
    for (let i = 1; i < columns; i++) this.velocity[i]! -= delta;
    this.picture = undefined;
    return add(impulse, scale(e, this.mobile * delta));
  }

  advance(dt: number, before: BodyState, after: BodyState) {
    const e = tankAxis(after.angle);
    const old = scale(tankAxis(before.angle), this.momentum);
    const gain =
      gravity * dt * e.y - dot(difference(after.velocity, before.velocity), e);
    // [LAW:one-source-of-truth] Depth measures from the lower wall of
    // a sealed chamber. The normal component vanishes at vertical and
    // builds against the opposite wall as the tank turns past it.
    const pressure = (gravity * Math.abs(e.x) * dt) / dx;
    const drag = Math.exp(-resistance * dt);
    const flux = (this.meanDepth * dt) / dx;
    // A sealed cell can send or receive at both ends simultaneously.
    // Reserve half its available volume and headroom for each face.
    for (let i = 1; i < columns; i++) {
      const l = this.depths[i - 1]!,
        r = this.depths[i]!;
      this.driven[i] = (this.velocity[i]! + pressure * (l - r) + gain) * drag;
      this.lower[i] = -Math.min(r, height - l) / (2 * flux);
      this.upper[i] = Math.min(l, height - r) / (2 * flux);
    }
    // [LAW:one-source-of-truth] Only accepted transfers move water or
    // the wall. Trial passes see identical depth, pressure and bounds.
    const impulse = this.solve(drag, e, old, after.mass);
    let peak = 0,
      changed = false;
    for (let i = 0; i < columns; i++) {
      const delta = flux * (this.trial[i]! - this.trial[i + 1]!);
      this.depths[i]! += delta;
      if (delta !== 0 || this.velocity[i] !== this.trial[i]) changed = true;
      peak = Math.max(peak, Math.abs(this.trial[i]!));
    }
    this.velocity.set(this.trial);
    if (changed) this.picture = undefined;
    return { impulse, peak };
  }

  // Clipping is nonexpansive, so the slope of the correction map lies
  // in [0,k]. Bracket between its value at zero and the linear response.
  private solve(drag: number, e: Point, old: Point, mass: number) {
    const k = (drag * this.mobile) / mass;
    let a = 0,
      b = 0,
      correction = 0,
      residual = 0;
    for (let pass = 0; pass < 40; pass++) {
      let sum = 0;
      for (let i = 1; i < columns; i++) {
        this.trial[i] = Math.max(
          this.lower[i]!,
          Math.min(this.upper[i]!, this.driven[i]! - drag * correction),
        );
        sum += this.trial[i]!;
      }
      const impulse = difference(old, scale(e, sum * this.faceMass));
      const next = dot(impulse, e) / mass;
      residual = next - correction;
      if (Math.abs(residual) < 1e-9) return impulse;
      if (!pass) {
        correction = next / (1 - k);
        a = Math.min(next, correction);
        b = Math.max(next, correction);
      } else {
        if (residual > 0) a = correction;
        else b = correction;
        correction = (a + b) / 2;
      }
    }
    throw Error("Liquid wall solve failed with residual " + residual + " m/s");
  }
}
