import { add, difference, rotate, scale, type Point } from "./geometry.js";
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
export function fraction(fill: number) {
  if (!(fill >= 0 && fill <= 1) || !Number.isFinite(fill))
    throw new RangeError("Expected a fill fraction from 0 to 1");
  return fill;
}

export function capacity(breadth: number, dry: number) {
  const mass = length * height * density * breadth;
  // [LAW:verifiable-goals] Rapier stops the loaded mass before the
  // relative-flow correction. At restitution e, a passive arrest needs
  // mobile mass / immobile mass <= (1-e)/(1+e). Use the entire capacity
  // against the dry mass, leaving both wall half cells as margin.
  const minimumDry = (mass * (1 + restitution)) / (1 - restitution);
  if (!(mass > 0 && dry >= minimumDry))
    throw new RangeError(
      "Use a positive tank breadth with a lighter payload or increase the dry mass",
    );
  return mass;
}

export interface LiquidSample {
  readonly fill: number;
  readonly mass: number;
  readonly length: number;
  readonly height: number;
  /** Metres above the floor, from the left wall to the right. */
  readonly depths: readonly number[];
  /** Axial m/s relative to the shell. Includes both sealed wall faces. */
  readonly speeds: readonly number[];
}

const axis = (angle: number) => rotate({ x: 1, y: 0 }, angle);
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;

// [LAW:decomposition] Linear staggered shallow water. Interior faces
// transport the mean depth, pressure comes from the adjacent columns.
// The two half cells at the walls move with the shell.
export class Tank {
  private readonly depths = new Float64Array(columns);
  private readonly speed = new Float64Array(columns + 1);
  private readonly trial = new Float64Array(columns + 1);
  private level = 0;

  constructor(private readonly fullMass: number) {}

  get fill() {
    return this.level;
  }
  get mass() {
    return this.fullMass * this.level;
  }

  get rate() {
    // Half a cell per shared interval. No wave in an empty or full tank.
    return this.level === 1
      ? 0
      : (2 * Math.sqrt(gravity * height * this.level)) / dx;
  }
  private momentum(speeds: Float64Array) {
    let sum = 0;
    for (let i = 1; i < columns; i++) sum += speeds[i]!;
    return (this.mass * sum) / columns;
  }

  // [LAW:composability] A port at the moving center supplies and removes
  // mass at shell velocity. Return any displaced relative momentum to
  // the shell. Draining uniformly preserves the surviving flow speeds.
  supply(next: number) {
    const old = this.level;
    const before = this.momentum(this.speed);
    if (next === old) return 0;
    if (next === 0 || next === 1) {
      this.depths.fill(height * next);
      this.speed.fill(0);
    } else if (next < old) {
      for (let i = 0; i < columns; i++) this.depths[i]! *= next / old;
    } else {
      const share = (next - old) / (1 - old);
      for (let i = 0; i < columns; i++) {
        this.depths[i]! += (height - this.depths[i]!) * share;
        this.speed[i]! *= old / next;
      }
    }
    this.level = next;
    return before - this.momentum(this.speed);
  }

  // [LAW:no-ambient-temporal-coupling] A push can be followed by a fill
  // at the very same time. Solve M ΔV + Δq = I at zero elapsed time.
  push({ mass, angle }: BodyState, impulse: Point) {
    if (!this.level || this.level === 1) return impulse;
    const e = axis(angle);
    const mobile = (this.mass * (columns - 1)) / columns;
    const delta = dot(impulse, e) / (mass - mobile);
    for (let i = 1; i < columns; i++) this.speed[i]! -= delta;
    return add(impulse, scale(e, mobile * delta));
  }

  // A sealed cell can send or receive at both ends simultaneously.
  // Reserve half its available volume and headroom for each face. The
  // bound is independent of trial speed, so clipping is nonexpansive.
  private flow(kick: number, pressure: number, drag: number, flux: number) {
    for (let i = 1; i < columns; i++) {
      const l = this.depths[i - 1]!,
        r = this.depths[i]!;
      const v = (this.speed[i]! + pressure * (l - r) + kick) * drag;
      const lower = -Math.min(r, height - l) / (2 * flux);
      const upper = Math.min(l, height - r) / (2 * flux);
      this.trial[i] = Math.max(lower, Math.min(upper, v));
    }
    return this.momentum(this.trial);
  }

  advance(dt: number, before: BodyState, after: BodyState) {
    if (!this.level || this.level === 1) return;
    const e = axis(after.angle);
    const old = scale(axis(before.angle), this.momentum(this.speed));
    const gain =
      gravity * dt * e.y - dot(difference(after.velocity, before.velocity), e);
    const pressure = (gravity * e.x * dt) / dx;
    const drag = Math.exp(-resistance * dt);
    const flux = (height * this.level * dt) / dx;
    // [LAW:one-source-of-truth] Solve the wall response from the same
    // initial state. Only the accepted flux can move water or the vessel.
    // The slope of the correction map is in [0,k]. Its fixed point
    // lies between its value at zero and the unclipped linear response.
    const k = (drag * this.mass * (columns - 1)) / (columns * after.mass);
    let a = 0,
      b = 0,
      correction = 0,
      residual = 0;
    for (let pass = 0; pass < 40; pass++) {
      const q = this.flow(gain - correction, pressure, drag, flux);
      const impulse = difference(old, scale(e, q));
      const next = dot(impulse, e) / after.mass;
      residual = next - correction;
      if (Math.abs(residual) < 1e-9) {
        let peak = 0;
        for (let i = 0; i < columns; i++) {
          this.depths[i]! += flux * (this.trial[i]! - this.trial[i + 1]!);
          peak = Math.max(peak, Math.abs(this.trial[i]!));
        }
        this.speed.set(this.trial);
        return { impulse, quiet: peak < 0.0008 };
      }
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

  snapshot(): LiquidSample {
    return {
      fill: this.level,
      mass: this.mass,
      length,
      height,
      depths: Object.freeze(Array.from(this.depths)),
      speeds: Object.freeze(Array.from(this.speed)),
    };
  }
}
