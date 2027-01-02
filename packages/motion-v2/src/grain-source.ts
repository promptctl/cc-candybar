import { inUnit, type Quantity, type Step } from "./description.js";
import { duration, durationSteps, type Duration } from "./duration.js";

export type GrainLifetime = Quantity<"simulation ms"> | "manual";
export interface EmitterOptions {
  readonly lifetime: GrainLifetime;
}

// A binding gives fixed and mounted requests the same source identity.
export const grainSource = Symbol.for("@promptctl/candymotion/grain-source");
export interface GrainSource {
  readonly lifetime: Duration | undefined;
  /** The initial setting; subsequent changes belong to the flight. */
  readonly initialLimit?: number;
}
export function limitValue(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw RangeError("expected a nonnegative whole live limit");
  return value;
}
export function source(options?: EmitterOptions): GrainSource {
  const lifetime =
    options !== undefined
      ? options.lifetime
      : ({ unit: "simulation ms", value: 1000 } as const);
  if (lifetime === "manual") return Object.freeze({ lifetime: undefined });
  const ms = inUnit("simulation ms", lifetime);
  if (ms <= 0) throw RangeError("expected a positive grain lifetime");
  return Object.freeze({ lifetime: Object.freeze(duration(ms)) });
}
// A request must be able to create its first life at its scheduled boundary.
export function checkBirth(source: GrainSource, tick: number, step: Step) {
  const span =
    source.lifetime && durationSteps(source.lifetime, duration(step.value));
  if (
    !Number.isSafeInteger(tick) ||
    (span !== undefined && !Number.isSafeInteger(tick + span))
  )
    throw RangeError("unrepresentable grain expiry");
  return span === undefined ? undefined : tick + span;
}
export interface SourceBinding {
  readonly state: object;
  readonly launches: object;
  readonly source: GrainSource;
}
export function sourceOf(
  value: object,
  state: object,
  launches: object,
): GrainSource | undefined {
  if (!(grainSource in value)) return undefined;
  const binding = (value as { readonly [grainSource]?: SourceBinding })[
    grainSource
  ];
  if (!binding) return undefined;
  if (binding.state !== state || binding.launches !== launches)
    throw RangeError("grain source belongs to another flight");
  return binding.source;
}
