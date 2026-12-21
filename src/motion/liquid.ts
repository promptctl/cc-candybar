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
export type Capacity = number & { readonly [capacityUnit]: true };
export function fraction(fill: number) {
  if (!(fill >= 0 && fill <= 1) || !Number.isFinite(fill))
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
  if (!(mass > 0 && dry >= minimumDry))
    throw new RangeError(
      "This tank needs a dry mass of at least " + minimumDry + " kg",
    );
  return mass as Capacity;
}

export interface LiquidSample {
  readonly fill: number;
  readonly mass: number;
  readonly length: number;
  readonly height: number;
  /** Metres above the floor, from the left wall to the right. */
  readonly depths: readonly number[];
  /** Axial m/s relative to the shell. Includes both sealed wall faces. */
  readonly velocities: readonly number[];
}

const axis = (angle: number) => rotate({ x: 1, y: 0 }, angle);

// [LAW:types-are-the-program] Only a partially filled vessel has mobile
// faces. Fill changes are the sole boundary between that state and a
// rigid payload. Zero mass also has a gauge while attached.
export function tank(fullMass: Capacity, fill: Fraction, prior?: LiquidSample) {
  const mass = fullMass * fill;
  const sample = (
    depths: ArrayLike<number>,
    velocities: ArrayLike<number>,
  ): LiquidSample =>
    Object.freeze({
      fill,
      mass,
      length,
      height,
      depths: Object.freeze(Array.from(depths)),
      velocities: Object.freeze(Array.from(velocities)),
    });
  if (fill === 0 || fill === 1) {
    const fixed = sample(
      new Float64Array(columns).fill(height * fill),
      new Float64Array(columns + 1),
    );
    return { mass, fill, surface: undefined, snapshot: () => fixed };
  }
  const surface = new Surface(mass, fill, prior);
  return { mass, fill, surface, snapshot: () => surface.read(sample) };
}
export type Tank = ReturnType<typeof tank>;

// [LAW:decomposition] Linear staggered shallow water. Each interior face
// carries one cell's mean water mass. Two half cells ride on the walls.
class Surface {
  private readonly depths = new Float64Array(columns);
  private readonly velocity = new Float64Array(columns + 1);
  private readonly trial = new Float64Array(columns + 1);
  private readonly lower = new Float64Array(columns + 1);
  private readonly upper = new Float64Array(columns + 1);
  private readonly driven = new Float64Array(columns + 1);
  private picture?: LiquidSample;
  readonly rate: number;
  private readonly mobile: number;
  private readonly faceMass: number;
  private readonly meanDepth: number;

  constructor(mass: number, fill: Fraction, prior?: LiquidSample) {
    this.faceMass = mass / columns;
    this.mobile = this.faceMass * (columns - 1);
    this.meanDepth = height * fill;
    // Half a cell per shared interval for the pressure wave.
    this.rate = (2 * Math.sqrt(gravity * this.meanDepth)) / dx;
    if (!prior) {
      this.depths.fill(this.meanDepth);
      return;
    }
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
  read(
    sample: (
      depths: ArrayLike<number>,
      velocities: ArrayLike<number>,
    ) => LiquidSample,
  ) {
    return (this.picture ??= sample(this.depths, this.velocity));
  }
  get momentum() {
    let sum = 0;
    for (let i = 1; i < columns; i++) sum += this.velocity[i]!;
    return sum * this.faceMass;
  }

  // [LAW:no-ambient-temporal-coupling] A push can be followed by a fill
  // at the very same time. Solve M ΔV + Δq = I at zero elapsed time.
  push({ mass, angle }: BodyState, impulse: Point) {
    const e = axis(angle);
    const delta = dot(impulse, e) / (mass - this.mobile);
    for (let i = 1; i < columns; i++) this.velocity[i]! -= delta;
    this.picture = undefined;
    return add(impulse, scale(e, this.mobile * delta));
  }

  advance(dt: number, before: BodyState, after: BodyState) {
    const e = axis(after.angle);
    if (e.x < Math.cos(0.16) - 1e-7)
      throw new RangeError(
        "Shallow liquid requires a floor tilt within ±0.16 radians",
      );
    const old = scale(axis(before.angle), this.momentum);
    const gain =
      gravity * dt * e.y - dot(difference(after.velocity, before.velocity), e);
    const pressure = (gravity * e.x * dt) / dx;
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
