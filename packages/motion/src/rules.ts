import type * as z from "zod/mini";
import { MotionError, type Reading, type Stop, type Vec } from "./contract.js";
import { connect, type Stream } from "./events.js";
import type { kickInput, pinSpeed } from "./values.js";
import {
  admit,
  pinInputs,
  placementInputs,
  sheet,
  speed,
  surface,
  type ContactProperties,
  type MaterialProperties,
  type Speed,
  type Surface,
} from "./values.js";

export type { ContactProperties } from "./values.js";

// [LAW:one-source-of-truth] The declarations travel with the actual rules.
// All placements can receive kicks. Only a pin with a default speed can
// accept a speed owner.
type Placement<K> = Rule<K, (typeof placementInputs)[number]>;
type Port = typeof kickInput | typeof pinSpeed;

type Connection<K, P extends Port> = P extends Port
  ? {
      key: K;
      port: P["name"];
      source: P["via"] extends "reading"
        ? Reading<z.input<P["value"]>>
        : Stream<Readonly<z.input<P["value"]>>>;
    }
  : never;

// [LAW:types-are-the-program] A prescribed motion, an unrestrained body
// and a layout spring are different owners of the same degree of freedom.
export type Drive =
  | { readonly kind: "follow" | "free" }
  | { readonly kind: "hold"; readonly speed: Speed };

type Choice =
  | { kind: "material"; settings: MaterialProperties }
  | { kind: "solid"; settings: Surface }
  | Drive
  | { kind: "grab" }
  | { kind: "kick"; source: Stream<Vec> };

// [LAW:parse-dont-validate] A rule packages a checked definition. The
// public caller can compose rules without forging unchecked cut geometry.
const definition = Symbol("rule");
export interface Rule<K, P extends Port = Port> {
  readonly [definition]: {
    readonly key: K;
    readonly ports: readonly P[];
    readonly choice: Choice;
  };
}

function rule<K>(key: K, choice: Choice): Placement<K> {
  return { [definition]: { key, choice, ports: placementInputs } };
}

// [LAW:types-are-the-program] Only resolved rules reach the solver.
// A reading is sampled separately for each installation of its definition.
export const sampleInput = Symbol("sample input");
interface Live<K> {
  readonly source: Reading<unknown>;
  readonly [sampleInput]: () => Rule<K>;
}
export type Proposal<K> = Rule<K> | Live<K>;
export interface Setup<K> {
  use(...rules: Array<Proposal<K>>): Stop;
  select<T>(
    input: Reading<T>,
    choose: (value: T) => ReadonlyArray<Proposal<K>>,
  ): Stop;
}

export function follow<K extends string>(key: K): Placement<K> {
  return rule(key, { kind: "follow" });
}

/** Admit the body under gravity without a layout spring. */
export function free<K extends string>(key: K): Placement<K> {
  return rule(key, { kind: "free" });
}

const defaultSpeed = speed.parse(1);

/** Pin at the current pose. Carry the pin with layout changes at speed in m/s. */
export function hold<K extends string>(
  key: K,
  settings?: { speed?: undefined },
): Rule<K, (typeof pinInputs)[number]>;
export function hold<K extends string>(
  key: K,
  settings: { speed?: number },
): Placement<K>;
export function hold<K extends string>(
  key: K,
  settings?: { speed?: number },
): Rule<K> {
  if (settings?.speed !== undefined)
    return rule(key, {
      kind: "hold",
      speed: admit(speed, settings.speed, `${key}.speed`),
    });
  return {
    [definition]: {
      key,
      choice: { kind: "hold", speed: defaultSpeed },
      ports: pinInputs,
    },
  };
}

/** Enable contact independently of a body's mass and its drive. */
export function solid<K extends string>(
  key: K,
  settings: ContactProperties,
): Placement<K> {
  return rule(key, {
    kind: "solid",
    settings: admit(surface, settings, `${key}.solid`),
  });
}

/** Permit a pointer to pull the moving material at its hit point. */
export function grab<K extends string>(key: K): Placement<K> {
  return rule(key, { kind: "grab" });
}

/** Areal density in kg/m². Cuts are increasing fractions of the control's width. */
export function material<K extends string>(
  key: K,
  settings: z.input<typeof sheet>,
): Placement<K> {
  return rule(key, {
    kind: "material",
    settings: admit(sheet, settings, `${key}.material`),
  });
}

/** One total impulse in N s, distributed by mass across the placement. */
export function kick<K extends string>(
  key: K,
  source: Connection<K, typeof kickInput>["source"],
): Placement<K> {
  return kickRule(key, source);
}

function kickRule<K>(key: K, source: Connection<K, Port>["source"]) {
  if (
    !source ||
    typeof source !== "object" ||
    !(connect in source) ||
    typeof source[connect] !== "function"
  )
    throw new MotionError(`Expected a motion event stream for ${key}.kick`);
  return rule(key, { kind: "kick", source });
}

// [LAW:types-are-the-program] Distribute over each rule before its ports.
// An unrelated pin cannot give a follower a speed input.
type ForRule<R> =
  R extends Rule<infer K extends string, infer P> ? Connection<K, P> : never;

export function bindInputs<const R extends ReadonlyArray<Rule<string>>>(
  rules: R,
  ...connections: Array<NoInfer<ForRule<R[number]>>>
): Array<Proposal<R[number][typeof definition]["key"]>>;
export function bindInputs(
  rules: ReadonlyArray<Rule<string>>,
  ...connections: Array<Connection<string, Port>>
): Array<Proposal<string>> {
  const result: Array<Proposal<string>> = [...rules];
  for (const { key, port, source } of connections) {
    const index = rules.findIndex(
      ({ [definition]: d }) =>
        d.key === key && d.ports.some((input) => input.name === port),
    );
    const input = rules[index]?.[definition].ports.find((p) => p.name === port);
    if (!input) throw new MotionError(`No input for ${key}.${port}`);
    if (input.count === "one" && result[index] !== rules[index])
      throw new MotionError(`Duplicate owner for ${key}.${port}`);
    if (input.via === "stream") result.push(kickRule(key, source));
    else {
      if (
        !source ||
        typeof source !== "object" ||
        !("get" in source) ||
        typeof source.get !== "function" ||
        typeof source.subscribe !== "function"
      )
        throw new MotionError(`Expected a reading for ${key}.${port}`);
      result[index] = {
        source,
        [sampleInput]: () =>
          rule(key, {
            kind: "hold",
            speed: admit(input.value, source.get(), `${key}.${port}`),
          }),
      };
    }
  }
  return result;
}

export interface Claims<K> {
  readonly drives: ReadonlyMap<K, Drive>;
  readonly solids: ReadonlyMap<K, Surface>;
  readonly grabs: ReadonlySet<K>;
  readonly materials: ReadonlyMap<K, MaterialProperties>;
}

// [LAW:single-enforcer] Check all owners, even for keys awaiting a fit.
// An impulse contributes alongside any number of other impulses.
export function resolve<K>(groups: Iterable<ReadonlyArray<Rule<K>>>) {
  const drives = new Map<K, Drive>();
  const solids = new Map<K, Surface>();
  const grabs = new Set<K>();
  const materials = new Map<K, MaterialProperties>();
  const kicks = new Map<Stream<Vec>, K[]>();
  for (const rules of groups) {
    for (const {
      [definition]: { key, choice },
    } of rules) {
      switch (choice.kind) {
        case "kick": {
          const targets = kicks.get(choice.source);
          if (targets) targets.push(key);
          else kicks.set(choice.source, [key]);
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
              prior.kind === choice.kind
                ? `Duplicate ${choice.kind} on ${key}`
                : `Conflicting drives on ${key}: ${prior.kind} and ${choice.kind}`,
            );
          drives.set(key, choice);
          break;
        }
        case "solid":
          if (solids.has(key))
            throw new MotionError(`Duplicate solid on ${key}`);
          solids.set(key, choice.settings);
          break;
        case "material":
          if (materials.has(key))
            throw new MotionError(`Duplicate material on ${key}`);
          materials.set(key, choice.settings);
          break;
      }
    }
  }
  return { drives, solids, grabs, materials, kicks };
}
