import {
  additiveField,
  type AdditiveSource,
  type Superposed,
} from "./additive-field.js";
import {
  inUnit,
  worldComponents,
  type Point,
  type Quantity,
  type Tick,
  type WorldVector,
} from "./description.js";
import { fieldComponents, fieldContext, type Field } from "./field.js";
import { observeRejectedPromise } from "./operation.js";
import type { GrainId } from "./grains.js";
import type { Velocity } from "./placement.js";
import { fraction, ratio, subtractRatios } from "./binary.js";

/** Adapt a borrowed velocity reading to a field usable by additiveField. */
export function velocityField(
  field: Field<Velocity | undefined>,
): Field<WorldVector<"m/s"> | undefined> {
  const sample = field.sample.bind(field);
  return Object.freeze({
    sample(at: Point<"world">, when: Tick) {
      const context = fieldContext(at, when);
      const velocity = sample(context.at, context.when);
      if (velocity === undefined) return;
      let frame: "world", x: number, y: number;
      try {
        ({ frame, xPerSecond: x, yPerSecond: y } = velocity);
        if (frame !== "world" || !Number.isFinite(x) || !Number.isFinite(y))
          throw RangeError("expected a finite world velocity");
      } catch (error) {
        observeRejectedPromise(velocity);
        throw error;
      }
      return Object.freeze({
        frame,
        x: Object.freeze({ unit: "m/s", value: x } as const),
        y: Object.freeze({ unit: "m/s", value: y } as const),
      });
    },
  });
}

/** A response receives the combined wind and the grain's starting motion. */
export type WindResponse = (
  wind: Superposed<"m/s">,
  velocity: Velocity,
  mass: Quantity<"kg">,
) => WorldVector<"N">;

export interface WindOptions {
  readonly sources: ReadonlyArray<AdditiveSource<"m/s">>;
  readonly response: WindResponse;
  /** "steady" promises the response and fields change only through an edit. */
  readonly time: "steady" | "varying";
}

export interface WindLoad {
  readonly wind: Superposed<"m/s">;
  readonly force: WorldVector<"N">;
}
/** The accepted force on one life during the report's interval. */
export interface WindReceipt extends WindLoad {
  readonly grain: GrainId;
}

/** Linear drag on a grain in a prescribed wind, in newtons. */
export function linearDrag(coefficient: Quantity<"kg/s">): WindResponse {
  const b = inUnit("kg/s", coefficient);
  if (b < 0) throw RangeError("expected a nonnegative drag coefficient");
  return (wind, velocity) => {
    const [x, y] = worldComponents("m/s", wind.value);
    const { frame, xPerSecond: vx, yPerSecond: vy } = velocity;
    if (frame !== "world" || !Number.isFinite(vx) || !Number.isFinite(vy))
      throw RangeError("expected a finite world velocity");
    function force(wind: number, motion: number) {
      if (!b || wind === motion) return 0;
      const result = b * (wind - motion);
      if (Number.isFinite(result) && Math.abs(result) >= 2 ** -1022)
        return result;
      // The relative velocity may overflow before multiplication by a small b.
      const [n, d] = subtractRatios(fraction(wind), fraction(motion));
      const [k, scale] = fraction(b);
      return ratio(n * k, d * scale);
    }
    const fx = force(x, vx),
      fy = force(y, vy);
    if (!Number.isFinite(fx) || !Number.isFinite(fy))
      throw RangeError("unrepresentable drag force");
    return Object.freeze({
      frame: "world",
      x: Object.freeze({ unit: "N", value: fx } as const),
      y: Object.freeze({ unit: "N", value: fy } as const),
    });
  };
}

export function captureWind(options: WindOptions) {
  if (!options) throw TypeError("expected wind options");
  const { sources, response, time } = options;
  if (
    !Array.isArray(sources) ||
    typeof response !== "function" ||
    (time !== "steady" && time !== "varying")
  )
    throw TypeError("expected a wind response and time contract");
  return Object.freeze({
    field: additiveField("m/s", sources),
    response: response.bind(options),
    time,
  });
}

export type WindPolicy = ReturnType<typeof captureWind>;

// Capture the response before another provider can reuse its output row.
export function windLoad(
  policy: WindPolicy,
  at: Point<"world">,
  when: Tick,
  velocity: Velocity,
  mass: Quantity<"kg">,
): WindLoad | undefined {
  const wind = policy.field.sample(at, when);
  if (!wind) return;
  const result = policy.response(wind, velocity, mass);
  const [x, y] = fieldComponents("world", "N", result);
  return Object.freeze({
    wind,
    force: Object.freeze({
      frame: "world",
      x: Object.freeze({ unit: "N", value: x } as const),
      y: Object.freeze({ unit: "N", value: y } as const),
    }),
  });
}
