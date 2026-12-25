import type * as z from "zod/mini";
import { MotionError, type Reading, type Stop, type Vec } from "./contract.js";
import { connect, type Stream } from "./events.js";
import {
  admit,
  force,
  pin,
  placement,
  resistance,
  rope,
  track,
  requirePoint,
  sheet,
  speed,
  spring as springSettings,
  surface,
  type ContactProperties,
  type ControlPoint,
  type Impulse,
  type MaterialProperties,
  type Setting,
  type Speed,
  type Surface,
} from "./values.js";

export type { ContactProperties } from "./values.js";

// [LAW:types-are-the-program] One rule owns the body's drive. Independently
// installed constraints can still bear the body in any of these modes.
export type Drive =
  | { readonly kind: "follow" }
  | { readonly kind: "free" }
  | { readonly kind: "drive"; readonly x: number; readonly y: number }
  | { readonly kind: "hold"; readonly speed: Speed };

export type ElasticDrive = Extract<Drive, { kind: "free" | "drive" }>;

// [LAW:parse-dont-validate] Narrow a control's drive to the subset an elastic
// member can bear, rejecting hold and follow at the rule boundary.
export function elasticDrive(key: unknown, drive: Drive): ElasticDrive {
  if (drive.kind === "hold" || drive.kind === "follow")
    throw new RuleConflict(
      String(key),
      "Move an elastic support by welding it to a driven control",
    );
  return drive;
}

/** A point on a control's material, in fractions of its sheet. */
export interface Anchor<K> {
  readonly key: K;
  readonly at: ControlPoint;
}

// [LAW:types-are-the-program] The declared relationship identifies the
// load. A spring and a damper can act on the very same material points.
export type Joint =
  | {
      readonly kind: "spring";
      readonly stiffness: number;
      readonly damping: number;
      readonly length: number;
    }
  | { readonly kind: "damper"; readonly damping: number }
  | { readonly kind: "rail"; readonly axis: "x" | "y" }
  | { readonly kind: "cord"; readonly length: number }
  | { readonly kind: "pivot" | "weld" };

export interface Connection<K> {
  readonly ends: readonly [Anchor<K>, Anchor<K>];
  readonly joint: Joint;
}

export function sameSettings(a: Joint, b: Joint) {
  switch (a.kind) {
    case "spring":
      return (
        b.kind === a.kind &&
        a.stiffness === b.stiffness &&
        a.damping === b.damping &&
        a.length === b.length
      );
    case "damper":
      return b.kind === a.kind && a.damping === b.damping;
    case "rail":
      return b.kind === a.kind && a.axis === b.axis;
    case "cord":
      return b.kind === a.kind && a.length === b.length;
    case "pivot":
    case "weld":
      return a.kind === b.kind;
  }
}

/** The one definition of equal contact surfaces. */
export function sameSurface(a: Surface | undefined, b: Surface | undefined) {
  return a?.friction === b?.friction && a?.restitution === b?.restitution;
}

/** The one definition of equal material. */
export function sameMaterial(
  a: MaterialProperties | undefined,
  b: MaterialProperties | undefined,
) {
  return (
    a?.density === b?.density &&
    a?.elastic?.depth === b?.elastic?.depth &&
    a?.elastic?.drag === b?.elastic?.drag &&
    a?.elastic?.maxStrain === b?.elastic?.maxStrain &&
    a?.cuts.length === b?.cuts.length &&
    (a?.cuts ?? []).every((cut, i) => cut === b?.cuts[i])
  );
}

/** The installation or selector whose choice installed a rule. */
export type Owner = object;

// [LAW:types-are-the-program] Each owner has authority over its own
// contributions. Independent owners may join the same two points, and each
// such connection acts. Within an owner, the joint kind and pair identify it.
export type Connections<K> = ReadonlyMap<
  Owner,
  ReadonlyMap<string, Connection<K>>
>;

function anchorId({ key, at: [u, v] }: Anchor<unknown>) {
  return JSON.stringify([key, u, v]);
}

type Choice<K> =
  | { kind: "material"; settings: MaterialProperties }
  | { kind: "solid"; settings: Surface }
  | Drive
  | { kind: "grab" }
  | { kind: "kick"; source: Stream<Impulse> }
  | { kind: "initial"; offset: Vec }
  | { kind: "connection"; connection: Connection<K> };

// [LAW:parse-dont-validate] A rule packages a checked definition. The
// public caller can compose rules without forging unchecked cut geometry.
const definition = Symbol("rule");
interface Definition<K> {
  /** The placement it claims, or the first end of a connection. */
  readonly key: K;
  readonly evaluate: (read: ReadSetting) => Choice<K>;
}
export interface Rule<K> {
  readonly [definition]: Definition<K>;
}

type ReadSetting = <T extends number>(input: Setting<T>, path: string) => T;

function rule<K>(key: K, evaluate: (read: ReadSetting) => Choice<K>): Rule<K> {
  return { [definition]: { key, evaluate } };
}

function connectPoints<K extends string>(
  a: Anchor<K>,
  b: Anchor<K>,
  name: string,
  settings: (read: ReadSetting) => Joint,
): Rule<K> {
  // [LAW:one-source-of-truth] Copy the checked point and key together so a
  // later descriptor edit cannot retarget a rule. A rail keeps its guide first.
  const copy = ({ key, at }: Anchor<K>) => {
    requirePoint(at, name);
    return Object.freeze({ key, at });
  };
  const first = copy(a),
    second = copy(b);
  const reversed = anchorId(first) > anchorId(second);
  return rule(first.key, (read) => {
    const joint = settings(read);
    const ends: Connection<K>["ends"] =
      reversed && joint.kind !== "rail" ? [second, first] : [first, second];
    return { kind: "connection", connection: { ends, joint } };
  });
}

/** Join two points of material with a spring. Ends are `point(u, v)`. */
export function spring<K extends string>(
  a: Anchor<K>,
  b: Anchor<K>,
  settings: z.input<typeof springSettings>,
): Rule<K> {
  const name = `${a.key}.spring.${b.key}`;
  const { stiffness, damping, length } = admit(springSettings, settings, name);
  return connectPoints(a, b, name, (read) => ({
    kind: "spring",
    stiffness: read(stiffness, `${name}.stiffness`),
    damping: read(damping, `${name}.damping`),
    length,
  }));
}

/** Oppose relative speed along the line between the anchors, in N s/m. */
export function damper<K extends string>(
  a: Anchor<K>,
  b: Anchor<K>,
  settings: z.input<typeof resistance>,
): Rule<K> {
  const name = `${a.key}.damper.${b.key}`;
  const { damping } = admit(resistance, settings, name);
  return connectPoints(a, b, name, (read) => ({
    kind: "damper",
    damping: read(damping, `${name}.damping`),
  }));
}

/** Limit separation to length in metres. Slack carries no load. */
export function cord<K extends string>(
  a: Anchor<K>,
  b: Anchor<K>,
  settings: z.input<typeof rope>,
): Rule<K> {
  const name = `${a.key}.cord.${b.key}`;
  const { length } = admit(rope, settings, name);
  return connectPoints(a, b, name, () => ({ kind: "cord", length }));
}

/** The anchors meet. Relative rotation is free. */
export function pivot<K extends string>(a: Anchor<K>, b: Anchor<K>): Rule<K> {
  return connectPoints(a, b, `${a.key}.pivot.${b.key}`, () => ({
    kind: "pivot",
  }));
}

/** Keep the selected pieces at their current relative pose. */
export function weld<K extends string>(a: Anchor<K>, b: Anchor<K>): Rule<K> {
  return connectPoints(a, b, `${a.key}.weld.${b.key}`, () => ({
    kind: "weld",
  }));
}

/** Slide along the guide's local axis through the first anchor. */
export function rail<K extends string>(
  guide: Anchor<K>,
  carriage: Anchor<K>,
  settings: z.input<typeof track>,
): Rule<K> {
  const name = `${guide.key}.rail.${carriage.key}`;
  const { axis } = admit(track, settings, name);
  return connectPoints(guide, carriage, name, () => ({ kind: "rail", axis }));
}

// [LAW:types-are-the-program] Only a caller-owned installation can be
// replaced. A selector's cleanup grants no authority over its choices.
declare const installation: unique symbol;
// A larger world can equip a helper that uses a subset of its keys.
// The installation accepts those keys. Only rules produce them.
export type Installation<K = never> = Stop & {
  readonly [installation]: (key: K) => void;
};

export interface Replacement<K> {
  readonly installation: Installation;
  readonly rules: ReadonlyArray<Rule<K>>;
}

export interface Setup<K> {
  use(...rules: Array<Rule<K>>): Installation<K>;
  select<T>(
    input: Reading<T>,
    choose: (value: T) => ReadonlyArray<Rule<K>>,
  ): Stop;
}

export function follow<K extends string>(key: K): Rule<K> {
  return rule(key, () => ({ kind: "follow" }));
}

/** Admit the body under gravity without a layout spring. */
export function free<K extends string>(key: K): Rule<K> {
  return rule(key, () => ({ kind: "free" }));
}

const defaultSpeed = speed.parse(1);

/** Offset in world metres at first fit. Subsequent changes affect future admissions only. */
export function initial<K extends string>(
  key: K,
  settings: z.input<typeof placement>,
): Rule<K> {
  const { offset } = admit(placement, settings, `${key}.initial`);
  return rule(key, () => ({ kind: "initial", offset }));
}

/** Apply a total force in world newtons, shared by mass across the pieces. */
export function drive<K extends string>(
  key: K,
  settings: z.input<typeof force>,
): Rule<K> {
  const { x, y } = admit(force, settings, `${key}.drive`);
  return rule(key, (read) => ({
    kind: "drive",
    x: read(x, `${key}.drive.x`),
    y: read(y, `${key}.drive.y`),
  }));
}

/** Pin at the current pose. Carry the pin with layout changes at speed in m/s. */
export function hold<K extends string>(
  key: K,
  settings: z.input<typeof pin> = {},
): Rule<K> {
  const { speed = defaultSpeed } = admit(pin, settings, key);
  return rule(key, (read) => ({
    kind: "hold",
    speed: read(speed, `${key}.speed`),
  }));
}

/** Enable contact independently of a body's mass and its drive. */
export function solid<K extends string>(
  key: K,
  settings: ContactProperties,
): Rule<K> {
  const { friction, restitution } = admit(surface, settings, `${key}.solid`);
  return rule(key, (read) => ({
    kind: "solid",
    settings: {
      friction: read(friction, `${key}.solid.friction`),
      restitution: read(restitution, `${key}.solid.restitution`),
    },
  }));
}

/** Permit a pointer to pull the moving material at its hit point. */
export function grab<K extends string>(key: K): Rule<K> {
  return rule(key, () => ({ kind: "grab" }));
}

/** Areal density in kg/m². Cuts are increasing fractions of the control's width. */
export function material<K extends string>(
  key: K,
  settings: z.input<typeof sheet>,
): Rule<K> {
  const name = `${key}.material`;
  const { elastic, ...properties } = admit(sheet, settings, name);
  if (!elastic)
    return rule(key, () => ({ kind: "material", settings: properties }));
  return rule(key, (read) => ({
    kind: "material",
    settings: {
      ...properties,
      elastic: {
        ...elastic,
        modulus: read(elastic.modulus, name + ".elastic.modulus"),
      },
    },
  }));
}

/** One total impulse in N s, distributed by mass across the placement. */
export function kick<K extends string>(
  key: K,
  source: Stream<Impulse>,
): Rule<K> {
  if (typeof source?.[connect] !== "function")
    throw new MotionError(`Expected a motion event stream for ${key}.kick`);
  return rule(key, () => ({ kind: "kick", source }));
}

export class RuleConflict extends MotionError {
  constructor(
    readonly key: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Claims<K> {
  readonly offsets: ReadonlyMap<K, Vec>;
  readonly drives: ReadonlyMap<K, Drive>;
  readonly solids: ReadonlyMap<K, Surface>;
  readonly grabs: ReadonlySet<K>;
  readonly materials: ReadonlyMap<K, MaterialProperties>;
  readonly connections: Connections<K>;
}

// A read-only projection and the emitting handle share one stream.
type Kicks<K> = Map<
  Stream<Impulse>[typeof connect],
  {
    source: Stream<Impulse>;
    keys: K[];
  }
>;

// [LAW:single-enforcer] Check all owners, even for keys awaiting a fit.
// An impulse contributes alongside any number of other impulses.
export function resolve<K>(
  groups: Iterable<readonly [Owner, ReadonlyArray<Rule<K>>]>,
  read: ReadSetting,
): Claims<K> & { kicks: Kicks<K> } {
  const offsets = new Map<K, Vec>();
  const drives = new Map<K, Drive>();
  const solids = new Map<K, Surface>();
  const grabs = new Set<K>();
  const materials = new Map<K, MaterialProperties>();
  const connections = new Map<Owner, Map<string, Connection<K>>>();
  const kicks: Kicks<K> = new Map();
  for (const [owner, rules] of groups) {
    for (const rule of rules) {
      const { key, evaluate } = rule[definition];
      const choice = evaluate(read);
      switch (choice.kind) {
        case "initial":
          if (offsets.has(key))
            throw new RuleConflict(
              String(key),
              `Duplicate initial placement on ${key}`,
            );
          offsets.set(key, choice.offset);
          break;
        case "connection": {
          const [a, b] = choice.connection.ends;
          const pair = `${choice.connection.joint.kind}:${anchorId(a)}${anchorId(b)}`;
          const owned = connections.get(owner) ?? new Map();
          if (owned.has(pair))
            throw new RuleConflict(
              String(key),
              `Duplicate connection between ${a.key} and ${b.key}`,
            );
          connections.set(owner, owned.set(pair, choice.connection));
          break;
        }
        case "kick": {
          const route = choice.source[connect];
          const targets = kicks.get(route);
          if (targets) targets.keys.push(key);
          else kicks.set(route, { source: choice.source, keys: [key] });
          break;
        }
        case "grab":
          if (grabs.has(key))
            throw new RuleConflict(String(key), `Duplicate grab on ${key}`);
          grabs.add(key);
          break;
        case "follow":
        case "free":
        case "drive":
        case "hold": {
          const prior = drives.get(key);
          if (prior)
            throw new RuleConflict(
              String(key),
              prior.kind === choice.kind
                ? `Duplicate ${choice.kind} on ${key}`
                : `Conflicting drives on ${key}: ${prior.kind} and ${choice.kind}`,
            );
          drives.set(key, choice);
          break;
        }
        case "solid":
          if (solids.has(key))
            throw new RuleConflict(String(key), `Duplicate solid on ${key}`);
          solids.set(key, choice.settings);
          break;
        case "material":
          if (materials.has(key))
            throw new RuleConflict(String(key), `Duplicate material on ${key}`);
          materials.set(key, choice.settings);
          break;
      }
    }
  }
  for (const [key, settings] of materials) {
    const claimed = drives.get(key);
    if (settings.elastic && claimed) elasticDrive(key, claimed);
  }
  return { offsets, drives, solids, grabs, materials, connections, kicks };
}
