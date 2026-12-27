import { ColorRgba } from "@promptctl/rich-js";
import type * as z from "zod/mini";
import {
  MotionError,
  type Observation,
  type Reading,
  type Stop,
  type ThermalSampleBatch,
  type Vec,
} from "./contract.js";
import { connect, type Stream } from "./events.js";
import type { Lamp } from "./geometry.js";
import { lookupPopulationSamples } from "./thermal.js";
import {
  admit,
  defaultAmbientKelvin,
  defaultDebrisBottom,
  debrisSchema,
  type DebrisOptions,
  elevationSetting,
  environmentSchema,
  airSchema,
  fanSchema,
  type AirOptions,
  type FanOptions,
  type Atmosphere,
  type Fan,
  type AirSettings,
  windSchema,
  type Wind,
  type WindOptions,
  force,
  lampSchema,
  gathering,
  press,
  stock,
  trigger,
  type Press,
  type Stock,
  type Trigger,
  type ShatterOptions,
  type AssembleOptions,
  pin,
  placement,
  populationSchema,
  resistance,
  rope,
  track,
  requirePoint,
  sheet,
  speed,
  spring as springSettings,
  surface,
  thermalSchema,
  type ContactProperties,
  type ContactSurface,
  type ControlPoint,
  type EnvironmentOptions,
  type GatherOptions,
  type MaterialSupply,
  type Impulse,
  type LampOptions,
  type MaterialInput,
  type MaterialProperties,
  type PopulationOptions,
  type PopulationProperties,
  type Setting,
  type Speed,
  type ThermalOptions,
  type ThermalSettings,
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
  | {
      readonly kind: "damper";
      readonly stiffness: 0;
      readonly length: 0;
      readonly damping: number;
    }
  | { readonly kind: "rail"; readonly axis: "x" | "y" }
  | { readonly kind: "cord"; readonly length: number }
  | { readonly kind: "pivot" | "weld" };

export interface Connection<K> {
  readonly ends: readonly [Anchor<K>, Anchor<K>];
  readonly joint: Joint;
}

/** The one definition of equal contact surfaces. */
export function sameSurface(
  a: ContactSurface | undefined,
  b: ContactSurface | undefined,
) {
  return (
    a?.friction === b?.friction &&
    a?.restitution === b?.restitution &&
    a?.fragmentContacts === b?.fragmentContacts
  );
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
    Boolean(a?.fracture) === Boolean(b?.fracture) &&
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

const populationBrand = Symbol("population");
export interface Population extends Rule<never> {
  readonly [populationBrand]: PopulationProperties;
}

export function isPopulation(value: unknown): value is Population {
  return (
    typeof value === "object" && value !== null && populationBrand in value
  );
}

type Choice<K> =
  | { kind: "lamp"; key: K; lamp: Lamp }
  | { kind: "elevation"; key: K; metres: number }
  | { kind: "transition"; change: Transition }
  | { kind: "instant"; key: K }
  | { kind: "gather"; key: K; supply: MaterialSupply }
  | { kind: "material"; key: K; settings: MaterialProperties }
  | { kind: "solid"; key: K; settings: ContactSurface }
  | { kind: "observeTouches" }
  | ({ key: K } & Drive)
  | { kind: "grab"; key: K }
  | { kind: "kick"; key: K; source: Stream<Impulse> }
  | { kind: "initial"; key: K; offset: Vec }
  | { kind: "connection"; connection: Connection<K> }
  | { kind: "air"; grid: AirSettings }
  | { kind: "fan"; force: Fan }
  | { kind: "wind"; velocity: Wind }
  | { kind: "environment"; kelvin: number }
  | { kind: "debris"; bottom: number }
  | { kind: "population"; handle: Population; properties: PopulationProperties }
  | { kind: "thermal"; key: K; settings: ThermalSettings }
  | {
      kind: "populationThermal";
      population: Population;
      settings: ThermalSettings;
    };

// [LAW:parse-dont-validate] [LAW:types-are-the-program] A rule packages a
// checked definition covariant in K, so key-free world rules (Rule<never>)
// compose directly in any Setup<K> while key-bound rules stay checked.
const definition = Symbol("rule");
interface Definition<K> {
  readonly keys: readonly K[];
  readonly evaluate: (read: ReadSetting) => Choice<K>;
}
export interface Rule<K> {
  readonly [definition]: Definition<K>;
}

type ReadSetting = <T extends number>(input: Setting<T>, path: string) => T;

function rule<K>(
  keys: readonly K[],
  evaluate: (read: ReadSetting) => Choice<K>,
): Rule<K> {
  return { [definition]: { keys, evaluate } };
}

export type Transition =
  | { readonly exit: Press; readonly enter?: undefined }
  | { readonly exit?: undefined; readonly enter: Stock }
  | { readonly exit: Press; readonly gate: Trigger; readonly enter: Stock };

const departing = Symbol("shatter");
const arriving = Symbol("assemble");
export interface Shatter extends Rule<never> {
  readonly [departing]: Press;
}
export interface Assemble extends Rule<never> {
  readonly [arriving]: Stock;
}

function transition(change: Transition) {
  return rule<never>([], () => ({ kind: "transition", change }));
}

/** Replace this member immediately while other controls shatter or assemble. */
export function instant<K extends string>(key: K): Rule<K> {
  return rule([key], () => ({ kind: "instant", key }));
}

/** Press each fitted row from left to right on a selection change. */
export function shatter(options: ShatterOptions = {}): Shatter {
  const exit = admit(press, options, "Shatter");
  return { ...transition({ exit }), [departing]: exit };
}

export function pressOf(exit: Shatter) {
  if (!exit?.[departing]) throw new MotionError("Expected shatter()");
  return exit[departing];
}

/** Supply newly admitted cuts, in metres relative to their destinations. */
export function assemble(options: AssembleOptions = {}): Assemble {
  const { from, offset } = admit(stock, options, "Assemble");
  const enter = Object.freeze({ from, offset });
  return { ...transition({ enter }), [arriving]: enter };
}

export function chain(
  exit: Shatter,
  gate: Trigger,
  enter: Assemble,
): Rule<never> {
  if (!enter?.[arriving]) throw new MotionError("Expected assemble()");
  return transition({
    exit: pressOf(exit),
    gate: admit(trigger, gate, "Chain"),
    enter: enter[arriving],
  });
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
  return rule([first.key, second.key], (read) => {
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
    stiffness: 0,
    length: 0,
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
  return rule([key], () => ({ kind: "follow", key }));
}

/** Mount a downward spotlight above a material point. Height is in metres above the sheet. */
export function lamp<K extends string>(
  { key, at }: Anchor<K>,
  options: LampOptions,
): Rule<K> {
  const name = `${key}.lamp`;
  requirePoint(at, name);
  const { height, candela, color } = admit(lampSchema, options, name);
  const rgb = ColorRgba.rgb24(color.toRgba());
  return rule([key], (read) => ({
    kind: "lamp",
    key,
    lamp: {
      at,
      rgb,
      height: read(height, name + ".height"),
      candela: read(candela, name + ".candela") * color.alpha,
    },
  }));
}

/** Raise a sheet toward the camera in metres, without changing planar mechanics. */
export function elevation<K extends string>(
  key: K,
  metres: z.input<typeof elevationSetting>,
): Rule<K> {
  const name = `${key}.elevation`;
  const value = admit(elevationSetting, metres, name);
  return rule([key], (read) => ({
    kind: "elevation",
    key,
    metres: read(value, name),
  }));
}

/** Admit the body under gravity without a layout spring. */
export function free<K extends string>(key: K): Rule<K> {
  return rule([key], () => ({ kind: "free", key }));
}

/** Draw this fit's loose pieces back, or supply its cuts at first admission. */
export function gather<K extends string>(
  key: K,
  options: GatherOptions,
): Rule<K> {
  const { supply } = admit(gathering, options, `${key}.gather`);
  return rule([key], () => ({ kind: "gather", key, supply }));
}

const defaultSpeed = speed.parse(1);

/** Offset in world metres at first fit. Subsequent changes affect future admissions only. */
export function initial<K extends string>(
  key: K,
  settings: z.input<typeof placement>,
): Rule<K> {
  const { offset } = admit(placement, settings, `${key}.initial`);
  return rule([key], () => ({ kind: "initial", key, offset }));
}

/** Apply a total force in world newtons, shared by mass across the pieces. */
export function drive<K extends string>(
  key: K,
  settings: z.input<typeof force>,
): Rule<K> {
  const { x, y } = admit(force, settings, `${key}.drive`);
  return rule([key], (read) => ({
    kind: "drive",
    key,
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
  return rule([key], (read) => ({
    kind: "hold",
    key,
    speed: read(speed, `${key}.speed`),
  }));
}

/** Enable contact independently of a body's mass and its drive. */
export function solid<K extends string>(
  key: K,
  settings: ContactProperties,
): Rule<K> {
  const { friction, restitution, fragmentContacts } = admit(
    surface,
    settings,
    `${key}.solid`,
  );
  return rule([key], (read) => ({
    kind: "solid",
    key,
    settings: {
      fragmentContacts,
      friction: read(friction, `${key}.solid.friction`),
      restitution: read(restitution, `${key}.solid.restitution`),
    },
  }));
}

/** Include geometric contact between solids in each frame while installed. */
export function observeTouches(): Rule<never> {
  return rule([], () => ({ kind: "observeTouches" }));
}

/** Permit a pointer to pull the moving material at its hit point. */
export function grab<K extends string>(key: K): Rule<K> {
  return rule([key], () => ({ kind: "grab", key }));
}

/** Areal density in kg/m². Cuts are increasing fractions of the control's width. */
export function material<K extends string>(
  key: K,
  settings: MaterialInput,
): Rule<K> {
  const name = `${key}.material`;
  const { elastic, fracture, ...properties } = admit(sheet, settings, name);
  if (!elastic)
    return rule([key], () => ({ kind: "material", key, settings: properties }));
  return rule([key], (read) => ({
    kind: "material",
    key,
    settings: {
      ...properties,
      elastic: {
        ...elastic,
        modulus: read(elastic.modulus, name + ".elastic.modulus"),
      },
      ...(fracture
        ? {
            fracture: {
              strength: read(fracture.strength, name + ".fracture.strength"),
              toughness: read(fracture.toughness, name + ".fracture.toughness"),
            },
          }
        : {}),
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
  return rule([key], () => ({ kind: "kick", key, source }));
}

/** Export loose material below this world Y coordinate, in metres. */
export function debris(options: DebrisOptions): Rule<never> {
  const { bottom } = admit(debrisSchema, options, "debris");
  return rule([], (read) => ({
    kind: "debris",
    bottom: read(bottom, "debris.bottom"),
  }));
}

/** Prescribe the ambient environment temperature in kelvin (defaults to 293.15 K). */
export function environment(settings: EnvironmentOptions): Rule<never> {
  const { kelvin } = admit(environmentSchema, settings, "environment");
  return rule([], (read) => ({
    kind: "environment",
    kelvin: read(kelvin, "environment.kelvin"),
  }));
}

/** One open, isothermal field in metres, shared by every camera. */
export function air(options: AirOptions): Rule<never> {
  const grid = admit(airSchema, options, "air");
  return rule([], () => ({ kind: "air", grid }));
}
/** Thrust on the gas in newtons at a world point in metres. */
export function fan(options: FanOptions): Rule<never> {
  const { at, x, y } = admit(fanSchema, options, "fan");
  return rule([], (read) => ({
    kind: "fan",
    force: { at, x: read(x, "fan.x"), y: read(y, "fan.y") },
  }));
}

/** Prescribed gas velocity (m/s) and density (kg/m³). */
export function wind(settings: WindOptions): Rule<never> {
  const { x, y, density } = admit(windSchema, settings, "wind");
  return rule([], (read) => ({
    kind: "wind",
    velocity: { x: read(x, "wind.x"), y: read(y, "wind.y"), density },
  }));
}

/** Declare a batched population of small material samples with per-sample mass and area. */
export function population(settings: PopulationOptions): Population {
  const properties = admit(populationSchema, settings, "population");
  const handle: Population = {
    [populationBrand]: properties,
    [definition]: {
      keys: [],
      evaluate: () => ({ kind: "population", handle, properties }),
    },
  };
  return Object.freeze(handle);
}

/** Read a specific installed population's thermal sample batch from an observation. */
export function samples<K>(
  observation: Observation<K>,
  target: Population,
): ThermalSampleBatch {
  if (!isPopulation(target))
    throw new MotionError("Expected a population rule handle");
  if (!observation?.thermal)
    throw new MotionError("Expected a motion observation");
  return lookupPopulationSamples(observation.thermal, target);
}

/** Give a control or sample population heat capacity, temperature, and cooling properties. */
export function thermal<K extends string>(
  key: K,
  settings: ThermalOptions,
): Rule<K>;
export function thermal(
  target: Population,
  settings: ThermalOptions,
): Rule<never>;
export function thermal<K extends string>(
  target: K | Population,
  settings: ThermalOptions,
): Rule<K> | Rule<never> {
  const pop = isPopulation(target);
  const name = pop ? "population.thermal" : `${String(target)}.thermal`;
  const parsed = admit(thermalSchema, settings, name);
  const evaluateSettings = (read: ReadSetting): ThermalSettings => ({
    specificHeat: parsed.specificHeat,
    kelvin: parsed.kelvin,
    convection: read(parsed.convection, `${name}.convection`),
    emissivity: read(parsed.emissivity, `${name}.emissivity`),
  });
  if (pop) {
    return rule([], (read) => ({
      kind: "populationThermal",
      population: target,
      settings: evaluateSettings(read),
    }));
  }
  if (typeof target !== "string")
    throw new MotionError("Expected a placement key or a population");
  return rule([target], (read) => ({
    kind: "thermal",
    key: target,
    settings: evaluateSettings(read),
  }));
}

export class RuleConflict extends MotionError {
  constructor(
    readonly key: string,
    message: string,
  ) {
    super(message);
  }
}

// [LAW:types-are-the-program] [LAW:parse-dont-validate] Bind each installed
// population's optional thermal settings directly onto its claimed record so
// an orphan thermal rule on an uninstalled population cannot be represented.
export interface ClaimedPopulation {
  readonly properties: PopulationProperties;
  readonly thermal: ThermalSettings | undefined;
}

export interface Claims<K> {
  readonly lamps: ReadonlyMap<K, readonly Lamp[]>;
  readonly elevations: ReadonlyMap<K, number>;
  readonly gatherings: ReadonlyMap<K, MaterialSupply>;
  readonly instant: ReadonlySet<K>;
  readonly transition?: Transition | undefined;
  readonly offsets: ReadonlyMap<K, Vec>;
  readonly drives: ReadonlyMap<K, Drive>;
  readonly solids: ReadonlyMap<K, ContactSurface>;
  readonly observeTouches: boolean;
  readonly grabs: ReadonlySet<K>;
  readonly materials: ReadonlyMap<K, MaterialProperties>;
  readonly connections: Connections<K>;
  readonly air?: Atmosphere | undefined;
  readonly wind?: Wind | undefined;
  readonly ambient: number;
  readonly debrisBottom: number;
  readonly thermals: ReadonlyMap<K, ThermalSettings>;
  readonly populations: ReadonlyMap<Population, ClaimedPopulation>;
}

export function sameLighting<K>(a: Claims<K>, b: Claims<K>) {
  if (a.elevations.size !== b.elevations.size || a.lamps.size !== b.lamps.size)
    return false;
  for (const [key, height] of a.elevations)
    if (height !== b.elevations.get(key)) return false;
  for (const [key, lights] of a.lamps) {
    const next = b.lamps.get(key);
    if (!next || next.length !== lights.length) return false;
    for (const [i, light] of lights.entries()) {
      const other = next[i]!;
      if (
        light.candela !== other.candela ||
        light.height !== other.height ||
        light.rgb !== other.rgb ||
        light.at[0] !== other.at[0] ||
        light.at[1] !== other.at[1]
      )
        return false;
    }
  }
  return true;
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
  const lamps = new Map<K, Lamp[]>();
  const elevations = new Map<K, number>();
  const gatherings = new Map<K, MaterialSupply>();
  const instant = new Set<K>();
  let change: Transition | undefined;
  const drives = new Map<K, Drive>();
  const solids = new Map<K, ContactSurface>();
  let observeTouches = false;
  const grabs = new Set<K>();
  const materials = new Map<K, MaterialProperties>();
  const connections = new Map<Owner, Map<string, Connection<K>>>();
  const kicks: Kicks<K> = new Map();
  let grid: AirSettings | undefined;
  const fans: Fan[] = [];
  let gas: Wind | undefined;
  let ambient: number | undefined;
  let bottom: number | undefined;
  const thermals = new Map<K, ThermalSettings>();
  const rawPopulations = new Map<Population, PopulationProperties>();
  const rawPopulationThermals = new Map<Population, ThermalSettings>();
  for (const [owner, rules] of groups) {
    for (const rule of rules) {
      const { evaluate } = rule[definition];
      const choice = evaluate(read);
      switch (choice.kind) {
        case "lamp": {
          const lights = lamps.get(choice.key) ?? [];
          lights.push(choice.lamp);
          lamps.set(choice.key, lights);
          break;
        }
        case "elevation":
          if (elevations.has(choice.key))
            throw new RuleConflict(
              String(choice.key),
              `Duplicate elevation on ${choice.key}`,
            );
          elevations.set(choice.key, choice.metres);
          break;
        case "instant":
          instant.add(choice.key);
          break;
        case "transition":
          if (change)
            throw new RuleConflict("layout", "Duplicate layout transition");
          change = choice.change;
          break;
        case "gather":
          if (gatherings.has(choice.key))
            throw new RuleConflict(
              String(choice.key),
              `Duplicate gather on ${choice.key}`,
            );
          gatherings.set(choice.key, choice.supply);
          break;
        case "initial":
          if (offsets.has(choice.key))
            throw new RuleConflict(
              String(choice.key),
              `Duplicate initial placement on ${choice.key}`,
            );
          offsets.set(choice.key, choice.offset);
          break;
        case "connection": {
          const [a, b] = choice.connection.ends;
          const pair = `${choice.connection.joint.kind}:${anchorId(a)}${anchorId(b)}`;
          const owned = connections.get(owner) ?? new Map();
          if (owned.has(pair))
            throw new RuleConflict(
              String(a.key),
              `Duplicate connection between ${a.key} and ${b.key}`,
            );
          connections.set(owner, owned.set(pair, choice.connection));
          break;
        }
        case "kick": {
          const route = choice.source[connect];
          const targets = kicks.get(route);
          if (targets) targets.keys.push(choice.key);
          else kicks.set(route, { source: choice.source, keys: [choice.key] });
          break;
        }
        case "grab":
          if (grabs.has(choice.key))
            throw new RuleConflict(
              String(choice.key),
              `Duplicate grab on ${choice.key}`,
            );
          grabs.add(choice.key);
          break;
        case "follow":
        case "free":
        case "drive":
        case "hold": {
          const prior = drives.get(choice.key);
          if (prior) throw conflictDrive(choice.key, prior, choice.kind);
          const { key, ...claimed } = choice;
          drives.set(key, claimed);
          break;
        }
        case "observeTouches":
          // [LAW:composability] One query serves every observer in this roster.
          observeTouches = true;
          break;
        case "solid":
          if (solids.has(choice.key))
            throw new RuleConflict(
              String(choice.key),
              `Duplicate solid on ${choice.key}`,
            );
          solids.set(choice.key, choice.settings);
          break;
        case "material":
          if (materials.has(choice.key))
            throw new RuleConflict(
              String(choice.key),
              `Duplicate material on ${choice.key}`,
            );
          materials.set(choice.key, choice.settings);
          break;
        case "air":
          if (grid) throw new RuleConflict("air", "Duplicate air field");
          grid = choice.grid;
          break;
        case "fan":
          fans.push(choice.force);
          break;
        case "wind":
          if (gas) throw new RuleConflict("wind", "Duplicate wind");
          gas = choice.velocity;
          break;
        case "debris":
          if (bottom !== undefined)
            throw new RuleConflict("debris", "Duplicate debris outlet");
          bottom = choice.bottom;
          break;
        case "environment":
          if (ambient !== undefined)
            throw new RuleConflict("environment", "Duplicate environment");
          ambient = choice.kelvin;
          break;
        case "population":
          if (rawPopulations.has(choice.handle))
            throw new RuleConflict("population", "Duplicate population");
          rawPopulations.set(choice.handle, choice.properties);
          break;
        case "thermal":
          if (thermals.has(choice.key))
            throw new RuleConflict(
              String(choice.key),
              `Duplicate thermal on ${choice.key}`,
            );
          thermals.set(choice.key, choice.settings);
          break;
        case "populationThermal":
          if (rawPopulationThermals.has(choice.population))
            throw new RuleConflict(
              "population",
              "Duplicate thermal on population",
            );
          rawPopulationThermals.set(choice.population, choice.settings);
          break;
      }
    }
  }
  if (fans.length && !grid)
    throw new RuleConflict("fan", "Fan requires an air field");
  for (const pop of rawPopulationThermals.keys()) {
    if (!rawPopulations.has(pop))
      throw new RuleConflict(
        "population",
        "Thermal rule requires an installed population",
      );
  }
  const populations = new Map<Population, ClaimedPopulation>();
  for (const [pop, properties] of rawPopulations) {
    populations.set(pop, {
      properties,
      thermal: rawPopulationThermals.get(pop),
    });
  }
  for (const [key, settings] of materials) {
    const claimed = drives.get(key);
    if (settings.elastic && claimed) elasticDrive(key, claimed);
  }
  for (const [key, supply] of gatherings) {
    if (!solids.has(key))
      throw new RuleConflict(
        String(key),
        `Gather requires a solid surface on ${key}`,
      );
    // [LAW:parse-dont-validate] Stock supplies rigid pieces and owns their
    // initial placement and drive. Recovery can coexist with driven remnants.
    if (supply === "recover") continue;
    if (materials.get(key)?.elastic)
      throw new RuleConflict(
        String(key),
        `Gather supplies rigid material on ${key}`,
      );
    if (offsets.has(key) || drives.has(key))
      throw new RuleConflict(
        String(key),
        `Gather supplies its own offset and drive on ${key}`,
      );
  }
  return {
    lamps,
    elevations,
    gatherings,
    instant,
    transition: change,
    offsets,
    drives,
    solids,
    observeTouches,
    grabs,
    materials,
    connections,
    air: grid ? { grid, fans } : undefined,
    wind: gas,
    ambient: ambient ?? defaultAmbientKelvin,
    debrisBottom: bottom ?? defaultDebrisBottom,
    thermals,
    populations,
    kicks,
  };
}

function conflictDrive<K>(key: K, prior: Drive, next: Drive["kind"]) {
  return new RuleConflict(
    String(key),
    prior.kind === next
      ? `Duplicate ${next} on ${key}`
      : `Conflicting drives on ${key}: ${prior.kind} and ${next}`,
  );
}
