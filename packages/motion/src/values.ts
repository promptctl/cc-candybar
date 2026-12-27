import { Oklch } from "@promptctl/rich-js";
import * as z from "zod/mini";
import { MotionError, type Reading, type Vec } from "./contract.js";

// [LAW:parse-dont-validate] Values cross this boundary once, before they
// can replace a working rule or advance the physical clock.
export function admit<T>(
  schema: z.ZodMiniType<T>,
  value: unknown,
  name: string,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  const path = [name, ...issue.path].join(".");
  if (issue.code === "unrecognized_keys")
    throw new MotionError(`${path}: unknown setting ${issue.keys.join(", ")}`, {
      cause: result.error,
    });
  throw new MotionError(`${path}: ${issue.message}`, { cause: result.error });
}

// [LAW:types-are-the-program] A runtime unit keeps the two argument
// positions distinct for JavaScript callers as well as TypeScript.
const unit = Symbol("unit");
type Measured<U extends string> = Vec & { readonly [unit]: U };
function pair<U extends string>(
  meaning: U,
  component: z.ZodMiniNumber<number>,
): z.ZodMiniType<Measured<U>, [number, number]> {
  return z.pipe(
    z.tuple([component, component], "Expected a pair of numbers"),
    z.transform((value) => {
      // Copying coordinates must not copy the proof onto an edited pair.
      const measured = Object.assign(value, { [unit]: meaning });
      Object.defineProperty(measured, unit, { enumerable: false });
      return Object.freeze(measured);
    }),
  );
}

const finite = z.number({ error: "Expected a finite number" });
const positive = finite.check(z.positive("Expected a positive value"));
const local = pair(
  "control",
  finite.check(
    z.gte(0, "Expected a coordinate in [0, 1)"),
    z.lt(1, "Expected a coordinate in [0, 1)"),
  ),
);
const newtonSeconds = pair("N s", finite);
export type ControlPoint = z.output<typeof local>;
export type Impulse = z.output<typeof newtonSeconds>;

export function point(u: number, v: number): ControlPoint {
  return admit(local, [u, v], "Control point");
}

export function impulse(x: number, y: number): Impulse {
  return admit(newtonSeconds, [x, y], "Impulse");
}

export function requireImpulse(push: Impulse, name: string) {
  if (push?.[unit] !== "N s")
    throw new MotionError(`${name}: expected impulse(x, y) in N s`);
}

export function requirePoint(at: ControlPoint, name: string) {
  if (at?.[unit] !== "control")
    throw new MotionError(`${name}: expected point(u, v)`);
}

export function requireStrike(at: ControlPoint, push: Impulse) {
  if (at?.[unit] !== "control")
    throw new MotionError("Expected point(u, v) followed by impulse(x, y)");
  requireImpulse(push, "Impulse");
}

// [LAW:one-source-of-truth] A setting is admitted at construction when
// constant and at each new sample when live. Both paths use the same bounds.
const reading = z.custom<Reading<number>>(
  (v) => typeof v?.get === "function" && typeof v.subscribe === "function",
  "Expected a numeric reading",
);

export interface LiveSetting<T extends number> {
  readonly source: Reading<number>;
  readonly schema: z.ZodMiniType<T, number>;
}
export type Setting<T extends number> = T | LiveSetting<T>;

function setting<T extends number>(
  schema: z.ZodMiniType<T, number>,
): z.ZodMiniType<Setting<T>, number | Reading<number>> {
  return z.pipe(
    z.union([schema, reading], "Expected a finite number or a numeric reading"),
    z.transform((input) =>
      typeof input === "number" ? input : { source: input, schema },
    ),
  );
}

const solverNumber = finite.check(
  z.refine(
    (n) => Number.isFinite(Math.fround(n)),
    "Value exceeds solver range",
  ),
);
const vector = z.readonly(z.tuple([solverNumber, solverNumber]));
export const placement = z.strictObject({ offset: vector });
export const force = z.strictObject({
  x: setting(solverNumber),
  y: setting(solverNumber),
});
export const track = z.strictObject({ axis: z.enum(["x", "y"]) });
const magnitude = solverNumber.check(
  z.refine(
    (n) => Math.fround(n) > 0,
    "Expected a positive value in solver range",
  ),
);
export const rope = z.strictObject({ length: magnitude.brand<"Metres">() });
export const resistance = z.strictObject({
  damping: setting(magnitude.brand<"NewtonSecondsPerMetre">()),
});

// A spring between two material points, in N/m and N s/m, at rest at a
// length in metres.
export const spring = z.strictObject({
  stiffness: setting(magnitude.brand<"NewtonsPerMetre">()),
  damping: z._default(
    setting(
      solverNumber
        .check(z.gte(0, "Damping must be nonnegative"))
        .brand<"NewtonSecondsPerMetre">(),
    ),
    0 as number & z.$brand<"NewtonSecondsPerMetre">,
  ),
  length: z._default(
    solverNumber
      .check(z.gte(0, "Length must be nonnegative"))
      .brand<"Metres">(),
    0 as number & z.$brand<"Metres">,
  ),
});

export const speed = positive.brand<"MetresPerSecond">();
export type Speed = z.output<typeof speed>;
export const pin = z.strictObject({ speed: z.optional(setting(speed)) });

const cuts = z
  .readonly(
    z
      .array(
        finite.check(
          z.gt(0, "Expected a cut in (0, 1)"),
          z.lt(1, "Expected a cut in (0, 1)"),
        ),
        "Expected an array of cut positions",
      )
      .check(
        z.refine(
          (xs) => xs.every((x, i) => i === 0 || xs[i - 1]! < x),
          "Cuts must increase strictly between zero and one",
        ),
      ),
  )
  .brand<"OrderedCuts">();
// [LAW:parse-dont-validate] An elastic member has a continuous rest
// lattice. Its modulus can be retuned with the material under load.
const elastic = z.readonly(
  z.strictObject({
    depth: magnitude.brand<"Metres">(),
    maxStrain: magnitude.check(z.lt(1)),
    modulus: setting(magnitude.brand<"Pascals">()),
    drag: solverNumber.check(z.gte(0)).brand<"PerSecond">(),
  }),
);
export type Elasticity = Omit<z.output<typeof elastic>, "modulus"> & {
  readonly modulus: Extract<z.output<typeof elastic>["modulus"], number>;
};
// [LAW:parse-dont-validate] Fracture thresholds require constitutive
// thickness and modulus from `elastic` so sub-threshold loads flex intact.
const fracture = z.readonly(
  z.strictObject({
    strength: setting(magnitude.brand<"Pascals">()),
    toughness: setting(magnitude.brand<"JoulesPerSquareMetre">()),
  }),
);
export interface FractureSettings {
  readonly strength: number;
  readonly toughness: number;
}
export type FractureOptions = z.input<typeof fracture>;

const base = {
  density: positive.brand<"KgPerSquareMetre">(),
  cuts,
};
const baseObject = z.readonly(z.strictObject(base));
export const sheet = z.readonly(
  z
    .strictObject({
      ...base,
      elastic: z.optional(elastic),
      fracture: z.optional(fracture),
    })
    .check(
      z.refine(
        (s) => !s.elastic || !s.cuts.length,
        "An elastic strip needs continuous material",
      ),
      z.refine(
        (s) => !s.fracture || Boolean(s.elastic),
        "Fracture requires elastic material",
      ),
    ),
);
// [LAW:types-are-the-program] [LAW:parse-dont-validate] Lift the elastic
// prerequisite for fracture into both input and parsed output types so
// fracture-without-elastic is unrepresentable at compile time and inland.
export type MaterialInput = z.input<typeof baseObject> &
  (
    | { readonly elastic?: undefined; readonly fracture?: undefined }
    | {
        readonly elastic: z.input<typeof elastic>;
        readonly fracture?: FractureOptions;
      }
  );
export type MaterialProperties = z.output<typeof baseObject> &
  (
    | { readonly elastic?: undefined; readonly fracture?: undefined }
    | {
        readonly elastic: Elasticity;
        readonly fracture?: FractureSettings;
      }
  );
export const defaultMaterial: MaterialProperties = baseObject.parse({
  density: 1,
  cuts: [],
});

const endpoint = z.string().check(z.trim(), z.minLength(1));
export const gathering = z.strictObject({
  supply: z.union([
    z.literal("recover"),
    z.readonly(z.strictObject({ from: endpoint, offset: vector })),
  ]),
});
export type GatherOptions = z.input<typeof gathering>;
export type MaterialSupply = z.output<typeof gathering>["supply"];
export const press = z.readonly(
  z.strictObject({
    front: z.optional(z.literal("left-to-right")),
    speed: z._default(magnitude, 1),
    /** Applied pressure in Pa. */
    pressure: z._default(magnitude, 8000),
    /** Target grain width in metres for compressed rigid stock. */
    grainSize: z.optional(magnitude.brand<"Metres">()),
  }),
);
export type ShatterOptions = z.input<typeof press>;
export type Press = z.output<typeof press>;
export const stock = z.strictObject({
  supply: z.optional(z.literal("new")),
  from: z._default(endpoint, "stock"),
  offset: z._default(vector, [-0.025, 0.055]),
});
export type AssembleOptions = z.input<typeof stock>;
export type Stock = Exclude<MaterialSupply, "recover">;
export const trigger = z.enum(["firstOpening", "lastBreak", "cold"]);
export type Trigger = z.output<typeof trigger>;

// A rigid carrier stores compression during a press, without acquiring
// a deformable lattice between loads.
export const pressedSheet = {
  depth: magnitude.brand<"Metres">().parse(0.008),
  modulus: magnitude.brand<"Pascals">().parse(40000),
  maxStrain: 0.2,
  drag: solverNumber.brand<"PerSecond">().parse(0),
} satisfies Elasticity;
export const brittle = {
  strength: 5000,
  toughness: 0.1,
} satisfies FractureSettings;
export const backingSurface = {
  fragmentContacts: "scene",
  friction: solverNumber.brand<"Friction">().parse(0.3),
  restitution: solverNumber.brand<"Restitution">().parse(0.1),
} satisfies ContactSurface;
export const defaultAmbientKelvin = 293.15;
export const kelvin = positive.brand<"Kelvin">();

export const environmentSchema = z.strictObject({
  kelvin: setting(kelvin),
});
export type EnvironmentOptions = z.input<typeof environmentSchema>;

export const defaultDebrisBottom = 2;
export const debrisSchema = z.strictObject({ bottom: setting(solverNumber) });
export type DebrisOptions = z.input<typeof debrisSchema>;

export const airSchema = z.readonly(
  z.strictObject({
    columns: z.int().check(z.positive()),
    rows: z.int().check(z.positive()),
    spacing: magnitude,
    depth: z._default(magnitude, 0.16),
    density: z._default(magnitude, 1.2),
    soundSpeed: z._default(magnitude, 2.5),
  }),
);
export type AirOptions = z.input<typeof airSchema>;
export type AirSettings = z.output<typeof airSchema>;
export const fanSchema = z.strictObject({ at: vector, ...force.shape });
export type FanOptions = z.input<typeof fanSchema>;
export interface Fan {
  readonly at: Vec;
  readonly x: number;
  readonly y: number;
}
export interface Atmosphere {
  readonly grid: AirSettings;
  readonly fans: readonly Fan[];
}

export const windSchema = z.strictObject({
  ...force.shape,
  density: z._default(magnitude, 1.2),
});
export type WindOptions = z.input<typeof windSchema>;
export interface Wind {
  readonly x: number;
  readonly y: number;
  readonly density: number;
}

const flight = z.readonly(
  z.strictObject({
    radius: magnitude,
    drag: z._default(solverNumber.check(z.gte(0)), 1),
    color: z._default(z.int().check(z.gte(0), z.lte(0xffffff)), 0xffffff),
    friction: z._default(finite.check(z.gte(0)), 0.3).brand<"Friction">(),
    restitution: z
      ._default(finite.check(z.gte(0), z.lte(1)), 0)
      .brand<"Restitution">(),
    contacts: z._default(z.enum(["all", "scene"]), "scene"),
    // World-space export box, independent of camera crops.
    origin: z._default(vector, [0, 0]),
    extent: z.readonly(z.tuple([magnitude, magnitude])),
  }),
);
export type Flight = z.output<typeof flight>;

export const populationSchema = z.readonly(
  z.strictObject({
    flight: z.optional(flight),
    mass: magnitude.brand<"Kilograms">(),
    area: positive.brand<"SquareMetres">(),
  }),
);
export type PopulationProperties = z.output<typeof populationSchema>;
export type PopulationOptions = z.input<typeof populationSchema>;

const nonnegativeFinite = finite.check(
  z.gte(0, "Expected a nonnegative value"),
);

export const elevationSetting = setting(nonnegativeFinite.brand<"Metres">());
export const lampSchema = z.strictObject({
  height: setting(magnitude.brand<"Metres">()),
  candela: setting(nonnegativeFinite.brand<"Candela">()),
  color: z._default(z.instanceof(Oklch), new Oklch(1, 0, 0)),
});
export type LampOptions = z.input<typeof lampSchema>;

export const thermalSchema = z.strictObject({
  specificHeat: positive.brand<"JoulesPerKgKelvin">(),
  kelvin: z.optional(kelvin),
  convection: z._default(
    setting(nonnegativeFinite.brand<"WattsPerSquareMetreKelvin">()),
    0 as number & z.$brand<"WattsPerSquareMetreKelvin">,
  ),
  emissivity: z._default(
    setting(
      finite
        .check(
          z.gte(0, "Emissivity must be nonnegative"),
          z.lte(1, "Emissivity must be at most one"),
        )
        .brand<"Emissivity">(),
    ),
    0 as number & z.$brand<"Emissivity">,
  ),
});
export interface ThermalSettings {
  readonly specificHeat: number;
  readonly kelvin: number | undefined;
  readonly convection: number;
  readonly emissivity: number;
}
export type ThermalOptions = z.input<typeof thermalSchema>;

// [LAW:types-are-the-program] Exclude simultaneous joules and kelvin at compile
// time as well as runtime admission.
export const heatSchema = z.union([
  z.strictObject({
    joules: finite,
    kelvin: z.optional(z.never()),
    from: z._default(endpoint, "heater"),
  }),
  z.strictObject({
    kelvin,
    joules: z.optional(z.never()),
    from: z._default(endpoint, "heater"),
  }),
]);
export type HeatEdit = z.output<typeof heatSchema>;
export type HeatOptions = z.input<typeof heatSchema>;

const depositItemSchema = z.strictObject({
  velocity: z.optional(vector),
  angle: z.optional(solverNumber),
  spin: z.optional(solverNumber),
  at: vector,
  kelvin: z.optional(kelvin),
});
export const depositSamplesSchema = z.readonly(
  z.array(depositItemSchema, "Expected an array of material samples"),
);
export const depositOptionsSchema = z.strictObject({
  from: z._default(endpoint, "supply"),
});
export type DepositSample = z.output<typeof depositItemSchema>;
export type DepositSampleInput = z.input<typeof depositItemSchema>;
export type DepositConfig = z.output<typeof depositOptionsSchema>;
export type DepositOptions = z.input<typeof depositOptionsSchema>;

const supply = z.strictObject({
  from: endpoint,
  mass: positive,
  velocity: z._default(vector, [0, 0]),
  spin: z._default(solverNumber, 0),
  kelvin: z.optional(kelvin),
});
// Removing the last of the sheet requires a replacement in the same operation.
export const transferSchema = z.union([
  z.strictObject({
    add: supply,
    remove: z.optional(
      z.strictObject({
        to: endpoint,
        mass: z.union([positive, z.literal("all")]),
      }),
    ),
  }),
  z.strictObject({
    remove: z.strictObject({ to: endpoint, mass: positive }),
    add: z.optional(z.never()),
  }),
]);
export type Transfer = z.output<typeof transferSchema>;
export type TransferOptions = z.input<typeof transferSchema>;

export const surface = z.strictObject({
  fragmentContacts: z._default(z.enum(["all", "scene"]), "all"),
  friction: setting(
    z
      .number({ error: "Friction must be finite" })
      .check(z.gte(0, "Friction must be nonnegative"))
      .brand<"Friction">(),
  ),
  restitution: setting(
    z
      .number({ error: "Restitution must be finite" })
      .check(
        z.gte(0, "Restitution must be nonnegative"),
        z.lte(1, "Restitution must be at most one"),
      )
      .brand<"Restitution">(),
  ),
});
export type ContactSurface = {
  readonly [P in keyof typeof surface.shape]: Extract<
    z.output<typeof surface>[P],
    number | string
  >;
};
export type ContactProperties = z.input<typeof surface>;
