import { MotionError, type Reading, type Stop, type Vec } from "./contract.js";
import { connect, type Stream } from "./events.js";

export interface MaterialProperties {
  readonly density: number;
  readonly cuts: readonly number[];
}

// [LAW:parse-dont-validate] A rule packages a checked definition. The
// public caller can compose rules without forging unchecked cut geometry.
const definition = Symbol("rule");
export interface Rule<K> {
  readonly [definition]:
    | (MaterialProperties & { readonly kind: "material"; readonly key: K })
    | { readonly kind: "follow" | "grab"; readonly key: K }
    | { readonly kind: "kick"; readonly key: K; readonly source: Stream<Vec> };
}
export interface Setup<K> {
  use(...rules: Array<Rule<K>>): Stop;
  select<T>(
    input: Reading<T>,
    choose: (value: T) => ReadonlyArray<Rule<K>>,
  ): Stop;
}

export function follow<K extends string>(key: K): Rule<K> {
  return { [definition]: { kind: "follow", key } };
}

/** Permit a pointer to pull the moving material at its hit point. */
export function grab<K extends string>(key: K): Rule<K> {
  return { [definition]: { kind: "grab", key } };
}

/** Areal density in kg/m². Cuts are increasing fractions of the control's width. */
export function material<K extends string>(
  key: K,
  { density, cuts }: { density: number; cuts: readonly number[] },
): Rule<K> {
  if (!(Number.isFinite(density) && density > 0))
    throw new MotionError("Density must be finite and positive");
  let left = 0;
  for (const cut of cuts) {
    if (!(cut > left && cut < 1))
      throw new MotionError("Cuts must increase strictly between zero and one");
    left = cut;
  }
  return { [definition]: { kind: "material", key, density, cuts: [...cuts] } };
}

/** One total impulse in N s, distributed by mass across the placement. */
export function kick<K extends string>(key: K, source: Stream<Vec>): Rule<K> {
  if (typeof source?.[connect] !== "function")
    throw new MotionError("Expected a motion event stream");
  return { [definition]: { kind: "kick", key, source } };
}

export interface Claims<K> {
  readonly follows: ReadonlySet<K>;
  readonly grabs: ReadonlySet<K>;
  readonly materials: ReadonlyMap<K, MaterialProperties>;
}

// [LAW:single-enforcer] Check all owners, even for keys awaiting a fit.
// An impulse contributes alongside any number of other impulses.
export function resolve<K>(groups: Iterable<ReadonlyArray<Rule<K>>>) {
  const follows = new Set<K>();
  const grabs = new Set<K>();
  const materials = new Map<K, MaterialProperties>();
  const kicks = new Map<Stream<Vec>, K[]>();
  for (const rules of groups) {
    for (const { [definition]: rule } of rules) {
      const { key } = rule;
      switch (rule.kind) {
        case "kick": {
          const targets = kicks.get(rule.source);
          if (targets) targets.push(key);
          else kicks.set(rule.source, [key]);
          break;
        }
        case "grab":
        case "follow": {
          const owners = rule.kind === "follow" ? follows : grabs;
          if (owners.has(key))
            throw new MotionError(`Duplicate ${rule.kind} on ${key}`);
          owners.add(key);
          break;
        }
        case "material":
          if (materials.has(key))
            throw new MotionError(`Duplicate material on ${key}`);
          materials.set(key, rule);
          break;
      }
    }
  }
  return { follows, grabs, materials, kicks };
}
