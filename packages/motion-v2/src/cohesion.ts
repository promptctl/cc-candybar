import { inUnit, type Quantity } from "./description.js";
import type { GrainInteraction, GrainSample } from "./grain-interaction.js";
import { unitBearing } from "./source.js";
import { scaledSum } from "./binary.js";

// These symbols cross installed copies of the public package just as flight
// identities and the existing interaction route do.
export const springLoad = Symbol.for("@promptctl/candymotion/spring-load");
export const springRoute = Symbol.for("@promptctl/candymotion/spring-route");
const spring = Symbol.for("@promptctl/candymotion/cohesion");

export interface CohesionOptions {
  readonly spacing?: Quantity<"m">;
  readonly reach?: Quantity<"m">;
  readonly pull?: Quantity<"N/m">;
  readonly push?: Quantity<"N/m">;
  readonly damping?: Quantity<"N s/m">;
}
export interface SpringLoad {
  readonly stiffness: number;
  readonly damping: number;
}
export interface SpringRoute {
  readonly scoped?: true;
  readonly from: ReadonlySet<symbol>;
  readonly to: ReadonlySet<symbol>;
  readonly load: (id: symbol, side: "from" | "to") => number;
  readonly coefficients: SpringLoad;
}
interface Spring {
  readonly spacing: number;
  readonly reach: number;
  readonly pull: number;
  readonly push: number;
  readonly damping: number;
}
export interface Cohesion {
  readonly [spring]: Spring;
}

export function captureCohesion(options: CohesionOptions): Cohesion {
  if (!options || typeof options !== "object")
    throw TypeError("expected cohesion options");
  const {
    spacing: spacingValue = { unit: "m", value: 1 },
    reach: reachValue = { unit: "m", value: 2 },
    pull: pullValue = { unit: "N/m", value: 4 },
    push: pushValue = { unit: "N/m", value: 4 },
    damping: dampingValue = { unit: "N s/m", value: 2 },
  } = options;
  const spacing = inUnit("m", spacingValue);
  const reach = inUnit("m", reachValue);
  const pull = inUnit("N/m", pullValue);
  const push = inUnit("N/m", pushValue);
  const damping = inUnit("N s/m", dampingValue);
  if (spacing <= 0 || reach <= spacing || pull < 0 || push < 0 || damping < 0)
    throw RangeError("invalid cohesion law");
  return Object.freeze({
    [spring]: Object.freeze({ spacing, reach, pull, push, damping }),
  });
}

// A spring's load remains relevant at zero force. The interaction carries it
// to the receiving life independently of the observable impulse.
export function springInteraction(cohesion: Cohesion): GrainInteraction {
  const law = cohesion[spring];
  const { spacing, reach, pull, push, damping } = law;
  const load = Object.freeze({
    stiffness: Math.max(pull, push),
    damping: pull || push ? damping : 0,
  });
  function impulse(
    first: GrainSample,
    second: GrainSample,
    step: { readonly value: number },
  ) {
    const dx = second.at.x - first.at.x,
      dy = second.at.y - first.at.y;
    const d = Math.hypot(dx, dy);
    if (!pull && !push) return undefined;
    const [nx, ny] = d ? unitBearing([dx, dy]) : [1, 0];
    const a = first.velocity,
      b = second.velocity;
    let speed =
      (nx ? (b.xPerSecond - a.xPerSecond) * nx : 0) +
      (ny ? (b.yPerSecond - a.yPerSecond) * ny : 0);
    if (!Number.isFinite(speed))
      speed = scaledSum(
        [
          b.xPerSecond * nx,
          -a.xPerSecond * nx,
          b.yPerSecond * ny,
          -a.yPerSecond * ny,
        ],
        1,
        0,
      );
    let force = (d - spacing) * (d < spacing ? push : pull) + damping * speed;
    if (!pull) force = Math.min(0, force);
    else if (!push) force = Math.max(0, force);
    const h = step.value / 1000;
    return {
      frame: "world" as const,
      unit: "N s" as const,
      x: -nx * force * h,
      y: -ny * force * h,
    };
  }
  return Object.freeze({
    range: Object.freeze({ unit: "m" as const, value: reach }),
    impulse,
    [springLoad]: load,
  });
}
