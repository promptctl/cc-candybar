import { MotionError, type Reading, type Stop, type Vec } from "./contract.js";
import { connect, type Stream } from "./events.js";

export interface MaterialProperties {
  readonly density: number;
  readonly cuts: readonly number[];
}

export interface ContactProperties {
  readonly friction: number;
  readonly restitution: number;
}

// [LAW:types-are-the-program] A prescribed motion, an unrestrained body
// and a layout spring are different owners of the same degree of freedom.
export type Drive =
  | { readonly kind: "follow" | "free" }
  | { readonly kind: "hold"; readonly speed: number };

// [LAW:parse-dont-validate] A rule packages a checked definition. The
// public caller can compose rules without forging unchecked cut geometry.
const definition = Symbol("rule");
export interface Rule<K> {
  readonly [definition]:
    | (MaterialProperties & { readonly kind: "material"; readonly key: K })
    | (ContactProperties & { readonly kind: "solid"; readonly key: K })
    | (Drive & { readonly key: K })
    | { readonly kind: "grab"; readonly key: K }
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

/** Admit the body under gravity without a layout spring. */
export function free<K extends string>(key: K): Rule<K> {
  return { [definition]: { kind: "free", key } };
}

/** Pin at the current pose. Carry the pin with layout changes at speed in m/s. */
export function hold<K extends string>(
  key: K,
  { speed = 1 }: { speed?: number } = {},
): Rule<K> {
  if (!Number.isFinite(speed) || speed <= 0)
    throw new MotionError("Pin speed must be finite and positive");
  return { [definition]: { kind: "hold", key, speed } };
}

/** Enable contact independently of a body's mass and its drive. */
export function solid<K extends string>(
  key: K,
  { friction, restitution }: ContactProperties,
): Rule<K> {
  if (!Number.isFinite(friction) || friction < 0)
    throw new MotionError("Friction must be finite and nonnegative");
  if (!Number.isFinite(restitution) || restitution < 0 || restitution > 1)
    throw new MotionError("Restitution must be between zero and one");
  return { [definition]: { kind: "solid", key, friction, restitution } };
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
  readonly drives: ReadonlyMap<K, Drive>;
  readonly solids: ReadonlyMap<K, ContactProperties>;
  readonly grabs: ReadonlySet<K>;
  readonly materials: ReadonlyMap<K, MaterialProperties>;
}

// [LAW:single-enforcer] Check all owners, even for keys awaiting a fit.
// An impulse contributes alongside any number of other impulses.
export function resolve<K>(groups: Iterable<ReadonlyArray<Rule<K>>>) {
  const drives = new Map<K, Drive>();
  const solids = new Map<K, ContactProperties>();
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
          if (grabs.has(key)) throw new MotionError(`Duplicate grab on ${key}`);
          grabs.add(key);
          break;
        case "follow":
        case "free":
        case "hold": {
          const prior = drives.get(key);
          if (prior)
            throw new MotionError(
              prior.kind === rule.kind
                ? `Duplicate ${rule.kind} on ${key}`
                : `Conflicting drives on ${key}: ${prior.kind} and ${rule.kind}`,
            );
          drives.set(key, rule);
          break;
        }
        case "solid":
          if (solids.has(key))
            throw new MotionError(`Duplicate solid on ${key}`);
          solids.set(key, rule);
          break;
        case "material":
          if (materials.has(key))
            throw new MotionError(`Duplicate material on ${key}`);
          materials.set(key, rule);
          break;
      }
    }
  }
  return { drives, solids, grabs, materials, kicks };
}
