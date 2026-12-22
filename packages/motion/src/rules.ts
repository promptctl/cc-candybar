import { MotionError } from "./contract.js";

interface Material<K> {
  readonly kind: "material";
  readonly key: K;
  readonly density: number;
  readonly cuts: readonly number[];
}

// [LAW:parse-dont-validate] A rule packages a checked definition. The
// public caller can compose rules without forging unchecked cut geometry.
const definition = Symbol("rule");
export interface Rule<K> {
  readonly [definition]:
    | Material<K>
    | { readonly kind: "follow"; readonly key: K };
}
export interface Setup<K> {
  use(...rules: Array<Rule<K>>): void;
}

export function follow<K extends string>(key: K): Rule<K> {
  return { [definition]: { kind: "follow", key } };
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

export function configure<K extends string>(
  install: (setup: Setup<K>) => void,
) {
  const drives = new Set<K>();
  const materials = new Map<K, Material<K>>();
  let open = true;
  try {
    install({
      use(...rules) {
        if (!open) throw new MotionError("Installation has finished");
        for (const { [definition]: rule } of rules) {
          const { key } = rule;
          if ((rule.kind === "follow" ? drives : materials).has(key))
            throw new MotionError(`Duplicate ${rule.kind} on ${key}`);
          if (rule.kind === "follow") drives.add(key);
          else materials.set(key, rule);
        }
      },
    });
  } finally {
    open = false;
  }
  return (key: K): Properties => {
    // [LAW:domain-language] Ordinary follow is one uncut sheet of unit
    // areal density. A supplied material changes its mass and partition.
    const substance = materials.get(key);
    return {
      follow: drives.has(key),
      density: substance?.density ?? 1,
      cuts: substance?.cuts ?? [],
    };
  };
}

export interface Properties {
  follow: boolean;
  density: number;
  cuts: readonly number[];
}
