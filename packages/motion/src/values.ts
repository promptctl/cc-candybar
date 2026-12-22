import * as z from "zod/mini";
import { MotionError } from "./contract.js";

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
  throw new MotionError(`${path}: ${issue.message}`, { cause: result.error });
}

// [LAW:types-are-the-program] A runtime unit keeps the two argument
// positions distinct for JavaScript callers as well as TypeScript.
const unit = Symbol("unit");
function pair<U extends string>(
  meaning: U,
  component: z.ZodMiniNumber<number>,
) {
  return z.pipe(
    z.tuple([component, component], "Expected a pair of numbers"),
    z.transform((value) =>
      Object.freeze(Object.assign(value, { [unit]: meaning })),
    ),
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

export function requireStrike(at: ControlPoint, push: Impulse) {
  if (at?.[unit] !== "control" || push?.[unit] !== "N s")
    throw new MotionError("Expected point(u, v) followed by impulse(x, y)");
}

export const speed = positive.brand<"MetresPerSecond">();
export type Speed = z.output<typeof speed>;

// [LAW:types-are-the-program] A feed can supply plain numbers or a
// measured impulse. A point already has a different physical meaning.
interface KickUnit {
  readonly [unit]?: Impulse[typeof unit];
}
type Components = z.input<typeof newtonSeconds>;
export const kickInput = {
  name: "kick",
  via: "stream",
  count: "many",
  value: z.pipe(
    z.custom<Components & KickUnit, Readonly<Components> & KickUnit>(
      (v) => v?.[unit] === undefined || v[unit] === "N s",
      "Expected an impulse in N s",
    ),
    newtonSeconds,
  ),
} as const;
export const pinSpeed = {
  name: "speed",
  via: "reading",
  count: "one",
  value: speed,
} as const;

export const placementInputs = [kickInput] as const;
export const pinInputs = [...placementInputs, pinSpeed] as const;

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
export const sheet = z.readonly(
  z.object({
    density: positive.brand<"KgPerSquareMetre">(),
    cuts,
  }),
);
export type MaterialProperties = z.output<typeof sheet>;
export const defaultMaterial = sheet.parse({ density: 1, cuts: [] });

export const surface = z.readonly(
  z.object({
    friction: z
      .number({ error: "Friction must be finite" })
      .check(z.gte(0, "Friction must be nonnegative"))
      .brand<"Friction">(),
    restitution: z
      .number({ error: "Restitution must be finite" })
      .check(
        z.gte(0, "Restitution must be nonnegative"),
        z.lte(1, "Restitution must be at most one"),
      )
      .brand<"Restitution">(),
  }),
);
export type Surface = z.output<typeof surface>;
export type ContactProperties = z.input<typeof surface>;
