import { inUnit, type Quantity, type Step } from "./description.js";
import { duration, durationSteps, type Duration } from "./duration.js";
import type { GrainId } from "./grains.js";

export type GrainLifetime = Quantity<"simulation ms"> | "manual";
export interface EmitterOptions {
  readonly lifetime: GrainLifetime;
}

// A binding gives fixed and mounted requests the same source identity.
export const grainSource = Symbol.for("@promptctl/candymotion/grain-source");
export interface GrainSource {
  readonly lifetime: Duration | undefined;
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
  const binding = (value as { readonly [grainSource]?: SourceBinding })[
    grainSource
  ];
  if (!binding) return undefined;
  if (binding.state !== state || binding.launches !== launches)
    throw RangeError("grain source belongs to another flight");
  return binding.source;
}

interface Life<P extends symbol> {
  readonly id: GrainId<P>;
  readonly source: GrainSource;
  readonly born: number;
  readonly due?: number;
}
interface Lives<P extends symbol> {
  readonly lives: ReadonlyMap<GrainId<P>, Life<P>>;
  readonly due: ReadonlyMap<number, ReadonlySet<GrainId<P>>>;
  readonly ticks: readonly number[];
}
export function emptyLives<P extends symbol>(): Lives<P> {
  return { lives: new Map(), due: new Map(), ticks: [] };
}
function insertion(ticks: readonly number[], value: number) {
  let lo = 0,
    hi = ticks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (ticks[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// [LAW:one-source-of-truth] An issued ID owns its deadline. The tick index
// only locates due IDs; retiring a life removes it from both views together.
export function editLives<P extends symbol>(prior: Lives<P>) {
  let lives: Map<GrainId<P>, Life<P>> | undefined;
  let due: Map<number, ReadonlySet<GrainId<P>>> | undefined;
  let ticks: number[] | undefined;
  const buckets = new Set<number>();
  function writableLives() {
    return (lives ??= new Map(prior.lives));
  }
  function writableTicks() {
    return (ticks ??= [...prior.ticks]);
  }
  function bucket(tick: number) {
    const index = (due ??= new Map(prior.due));
    if (!buckets.has(tick)) {
      index.set(tick, new Set(index.get(tick)));
      buckets.add(tick);
    }
    return index.get(tick) as Set<GrainId<P>>;
  }
  return {
    born(id: GrainId<P>, source: GrainSource, tick: number, step: Step) {
      checkBirth(source, tick, step);
      const span =
        source.lifetime && durationSteps(source.lifetime, duration(step.value));
      const end = span === undefined ? undefined : tick + span;
      if (end !== undefined && !Number.isSafeInteger(end))
        throw RangeError("unrepresentable grain expiry");
      writableLives().set(id, { id, source, born: tick, due: end });
      if (end !== undefined) {
        const members = bucket(end);
        if (!members.size) {
          const ordered = writableTicks();
          ordered.splice(insertion(ordered, end), 0, end);
        }
        members.add(id);
      }
    },
    retire(id: GrainId<P>) {
      const life = (lives ?? prior.lives).get(id);
      if (!life) return;
      writableLives().delete(id);
      if (life.due !== undefined) {
        const members = bucket(life.due);
        members.delete(id);
        if (!members.size) {
          due!.delete(life.due);
          buckets.delete(life.due);
          const ordered = writableTicks();
          ordered.splice(insertion(ordered, life.due), 1);
        }
      }
    },
    expiring(tick: number): readonly GrainId<P>[] {
      const first = (ticks ?? prior.ticks)[0];
      return first !== undefined && first <= tick
        ? [...(due ?? prior.due).get(first)!]
        : [];
    },
    finish(): Lives<P> {
      return lives
        ? { lives, due: due ?? prior.due, ticks: ticks ?? prior.ticks }
        : prior;
    },
  };
}
