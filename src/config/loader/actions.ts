// [LAW:one-source-of-truth] An authored action is a closed record. Its fields
// determine parsing, the editor schema and the keys offered in diagnostics.
import { placementSettingKey } from "../placement-identity.js";
import {
  STARTABLE_AGENT_IDS,
  startableAgentOf,
  type StartableAgentId,
} from "../../agents/registry.js";
import { advisory, keyLocator, type Advisory } from "./diagnostics.js";
import nodePath from "path-browserify";
import {
  LAYER_CHOICES,
  type ActionDecl,
  type DealScope,
  type SettingWrite,
  type ActionKey,
  type OptionDomain,
} from "../action.js";
import { actionValueSpelling } from "./persist-target.js";
import { DEFAULT_WRITE_LAYER, type LayerChoice } from "../layer-role.js";
import {
  gestureBindingSpellings,
  parseOneDelivered,
  PLAIN_CLICK,
  type GestureName,
} from "../../click/gesture.js";
import { clickValue, layoutComponent } from "../../click/wire-value.js";
import {
  parseSlashLine,
  SLASH_LINE_PATTERN,
  type SlashLine,
} from "../../claude-input/slash-line.js";
import {
  describeType,
  describeValue,
  ENV_NAME,
  isPlainObject,
  issue,
  objectJson,
  type JsonNode,
  type ValidateCtx,
} from "./validate-core.js";

export function validateActions(
  ctx: ValidateCtx,
  raw: unknown,
  home: ActionHome,
): Record<string, ActionDecl> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) {
    issue(
      ctx,
      "actions",
      `actions must be an object, got ${describeType(raw)}`,
    );
    return {};
  }
  // [LAW:types-are-the-program] Null-prototype record for user-keyed data, so an
  // action named "__proto__"/"constructor" is an ordinary own property, never a
  // prototype-chain mutation — matching the widgets block and the compiled maps.
  const out: Record<string, ActionDecl> = Object.create(null) as Record<
    string,
    ActionDecl
  >;
  for (const [name, decl] of Object.entries(raw)) {
    const parsed = validateActionDecl(ctx, `actions.${name}`, decl, home);
    if (parsed !== null) out[name] = parsed;
  }
  return out;
}

// [LAW:parse-dont-validate] An action's `on:` as canonical gestures, each
// naming the action it runs. Whether those names resolve is a cross-ref
// concern, as for a `do` member.
function validateGestures(
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
): Record<GestureName, string> | null {
  if (!isPlainObject(raw)) {
    issue(
      ctx,
      `${path}.on`,
      `${path}.on must map gestures to action names, got ${describeType(raw)}`,
    );
    return null;
  }
  const out: Record<GestureName, string> = Object.create(null) as Record<
    GestureName,
    string
  >;
  let valid = true;
  for (const [spelling, target] of Object.entries(raw)) {
    const at = `${path}.on.${spelling}`;
    // `hover` is a binding too: what a click means on a surface that cannot
    // see the pointer move, in the statusline's hover mode.
    const gesture = parseOneDelivered(spelling);
    if (gesture.kind === "failed") {
      issue(ctx, at, gesture.reason);
      valid = false;
      continue;
    }
    const name = gesture.value;
    if (name === PLAIN_CLICK) {
      issue(
        ctx,
        at,
        `"${spelling}" is the plain click, which is the action's own effects: declare them on the action`,
      );
      valid = false;
    } else if (name in out) {
      issue(ctx, at, `"${spelling}" is the gesture ${name}, bound twice`);
      valid = false;
    } else if (typeof target !== "string" || target === "") {
      issue(
        ctx,
        at,
        `${at} must name a declared action, got ${describeValue(target)}`,
      );
      valid = false;
    } else out[name] = target;
  }
  return valid ? out : null;
}

export type ActionHome =
  | { readonly dir: string | null }
  | { readonly text: string };

// The home of a table parsed from `filePath`: a file's directory when it is
// one, else the text's name (a label in angle brackets names no file).
export function actionHomeOf(filePath: string): ActionHome {
  // The bundled config has no file: its runs go in the user's home, which the
  // daemon knows and this parse, at import, does not.
  if (filePath === "<default>") return { dir: null };
  return nodePath.isAbsolute(filePath)
    ? { dir: nodePath.dirname(filePath) }
    : { text: filePath };
}

// A present value produces a typed field or a field issue. Absent values are
// handled by the field's presence policy before the parser sees input.
interface PresentField<T> {
  readonly json: JsonNode;
  parse(
    ctx: ValidateCtx,
    path: string,
    name: string,
    raw: Record<string, unknown>,
    home: ActionHome,
  ): T | undefined;
}
type RequiredField<T> = PresentField<T> & { readonly required: true };
type OptionalField<T> = PresentField<T> & { readonly required: false };
type DefaultedField<T> = OptionalField<T> & { readonly fallback: () => T };
type ActionField<T> = RequiredField<T> | OptionalField<T> | DefaultedField<T>;

type Value<T> = { value: T } | { error: string };
function required<T>(
  json: JsonNode,
  read: (raw: unknown, name: string) => Value<T>,
): RequiredField<T> {
  return {
    required: true,
    json,
    parse(ctx, path, name, raw) {
      const parsed = read(raw[name], name);
      if ("value" in parsed) return parsed.value;
      issue(ctx, path + "." + name, parsed.error);
      return undefined;
    },
  };
}
function defaulted<T>(
  spec: RequiredField<T>,
  fallback: () => T,
): DefaultedField<T> {
  return { ...spec, required: false, fallback };
}
const text = required<string>({ type: "string" }, (raw, name) =>
  typeof raw === "string"
    ? { value: raw }
    : { error: `${name} must be a string, got ${describeValue(raw)}` },
);
function choice<const T extends string | boolean>(
  values: readonly T[],
  requirement: string,
) {
  return required<T>({ enum: values }, (raw, name) =>
    values.some((value) => value === raw)
      ? { value: raw as T }
      : { error: `${name} ${requirement}, got ${describeValue(raw)}` },
  );
}
// [LAW:single-enforcer] The agent a `launch` action starts, parsed by the
// registry's one parse.
const startableAgent = required<StartableAgentId>(
  { enum: STARTABLE_AGENT_IDS },
  (raw, name) => {
    const agent = typeof raw === "string" ? startableAgentOf(raw) : undefined;
    return agent === undefined
      ? {
          error: `${name} must name an agent candybar can start: ${STARTABLE_AGENT_IDS.join(", ")}, got ${describeValue(raw)}`,
        }
      : { value: agent.id };
  },
);
function wireField(shape: typeof clickValue, subject?: string) {
  return required<string>(shape.json, (raw, name) => {
    const value = shape.parse(raw);
    return value === null
      ? { error: `${subject ?? name} ${shape.rule}, got ${describeValue(raw)}` }
      : { value };
  });
}
function words(
  minItems: number,
  shape: typeof clickValue,
  end: string,
): RequiredField<readonly string[]> {
  return required<readonly string[]>(
    { type: "array", items: shape.json, minItems, uniqueItems: true },
    (raw, name) => {
      if (
        !Array.isArray(raw) ||
        !raw.every((word): word is string => typeof word === "string")
      )
        return {
          error: `${name} must be an array of strings, got ${describeValue(raw)}`,
        };
      if (raw.length < minItems)
        return {
          error:
            minItems === 2
              ? `${name} needs at least two members`
              : `${name} must declare a non-empty array of values`,
        };
      const refused = raw.find((word) => shape.parse(word) === null);
      if (refused !== undefined)
        return {
          error: `${name} members ${shape.rule} on the ${end} wire, got ${describeValue(refused)}`,
        };
      if (new Set(raw).size !== raw.length)
        return { error: `${name} array members must be unique` };
      return { value: raw };
    },
  );
}
function domain(
  shape: typeof clickValue,
  end: string,
): RequiredField<OptionDomain> {
  const list = words(1, shape, end);
  return {
    required: true,
    json: { anyOf: [{ type: "string", minLength: 1 }, list.json] },
    parse(ctx, path, name, raw, home) {
      const v = raw[name];
      if (typeof v !== "string") return list.parse(ctx, path, name, raw, home);
      if (v !== "") return v;
      issue(ctx, path + "." + name, `${name} must be a non-empty domain name`);
      return undefined;
    },
  };
}
const integer = required<number>({ type: "integer" }, (v, name) =>
  typeof v === "number" && Number.isInteger(v)
    ? { value: v }
    : { error: `${name} must be an integer, got ${describeValue(v)}` },
);
const increment = required<number>(
  { type: "integer", not: { const: 0 } },
  (v, name) =>
    typeof v === "number" && Number.isInteger(v) && v !== 0
      ? { value: v }
      : { error: `${name} must be a non-zero integer` },
);
export function gestureBindingsJson(): JsonNode {
  const groups = gestureBindingSpellings();
  // Each alias is an admissible property name, but one gesture has one
  // target. Draft 7 can forbid every pair of equivalent property names.
  return {
    type: "object",
    propertyNames: { enum: groups.flat() },
    additionalProperties: { type: "string", minLength: 1 },
    not: {
      anyOf: groups.flatMap((aliases) =>
        aliases.flatMap((a, i) =>
          aliases.slice(i + 1).map((b) => ({ required: [a, b] })),
        ),
      ),
    },
  };
}
const gestures: OptionalField<Record<GestureName, string>> = {
  required: false,
  json: { $ref: "#/definitions/GestureBindings" },
  parse: (ctx, path, name, raw) =>
    validateGestures(ctx, path, raw[name]) ?? undefined,
};
// The variable that says why the action cannot act. Whether it is declared is
// a cross-ref concern, as for a gesture's target.
const availability: OptionalField<string> = {
  required: false,
  json: { type: "string", minLength: 1 },
  parse(ctx, path, name, raw) {
    const v = raw[name];
    if (typeof v === "string" && v !== "") return v;
    issue(
      ctx,
      `${path}.${name}`,
      `${path}.${name} must name a declared variable, got ${describeValue(v)}`,
    );
    return undefined;
  },
};
const program = required<readonly [string, ...string[]]>(
  {
    type: "array",
    minItems: 1,
    items: [{ type: "string", minLength: 1 }],
    additionalItems: { type: "string" },
  },
  (v) =>
    Array.isArray(v) &&
    typeof v[0] === "string" &&
    v[0] !== "" &&
    v.every((x) => typeof x === "string")
      ? { value: [v[0], ...v.slice(1)] }
      : {
          error: `run must list the program and its arguments, each a template string, the program first and not empty, got ${describeValue(v)}`,
        },
);
// A program's argv and its declaring directory can each be wrong. Read
// both before constructing the run even when another record field failed.
const programInFile: RequiredField<{
  run: readonly [string, ...string[]];
  cwd: string | null;
}> = {
  ...program,
  parse(ctx, path, name, raw, home) {
    const run = program.parse(ctx, path, name, raw, home);
    if ("text" in home) {
      issue(
        ctx,
        path + "." + name,
        `a run action runs in the directory of the file that declares it, and ${home.text} is no file`,
      );
      return undefined;
    }
    return run && { run, cwd: home.dir };
  },
};
const environment = required<Record<string, string>>(
  {
    type: "object",
    propertyNames: { pattern: ENV_NAME.source },
    additionalProperties: { type: "string" },
  },
  (v) =>
    isPlainObject(v) &&
    Object.entries(v).every(
      ([k, val]) => ENV_NAME.test(k) && typeof val === "string",
    )
      ? { value: v as Record<string, string> }
      : {
          error: `env must map variable names to template strings, got ${describeValue(v)}`,
        },
);
const refresh = required<string[]>(
  { type: "array", items: { type: "string", minLength: 1 } },
  (v) =>
    Array.isArray(v) &&
    v.every((item): item is string => typeof item === "string" && item !== "")
      ? { value: v }
      : {
          error: `refreshes must list the names of the sources the program writes, got ${describeValue(v)}`,
        },
);
// [LAW:parse-dont-validate] Resolve the public placement address once. The
// resulting key is the same one the wrench and setting table use. An address
// names no preset, so a write that still names one keeps loading and every
// preset placing the address draws it.
const placementWrite = {
  placement: text,
  segment: text,
  setting: text,
  value: text,
};
const settingsWrites = required<readonly SettingWrite[]>(
  {
    type: "array",
    minItems: 1,
    items: {
      oneOf: [
        objectJson({ key: text, value: text }),
        objectJson(placementWrite),
        objectJson({ preset: text, ...placementWrite }),
      ],
    },
  },
  (raw) => {
    if (!Array.isArray(raw) || raw.length === 0)
      return { error: "settings needs at least one write" };
    const writes: SettingWrite[] = [];
    const nonEmpty = (v: unknown): v is string =>
      typeof v === "string" && v !== "";
    for (const [index, item] of raw.entries()) {
      const invalid = {
        error: `settings[${index}] needs a key or placement, segment and setting, and a string value`,
      };
      if (!isPlainObject(item) || typeof item.value !== "string")
        return invalid;
      // [LAW:one-type-per-behavior] Two writes, told apart by the field that
      // names each: a key, or an address. `preset` is the one optional field
      // an address write admits, and it names nothing: a per-segment setting
      // is held by address, so it reaches every preset that places it. It is
      // still read because configs written when it scoped the write carry it.
      const { key, preset, placement, segment, setting, value, ...rest } = item;
      const extra = Object.keys(rest).length > 0;
      if (key !== undefined) {
        const addressed = [preset, placement, segment, setting].some(
          (v) => v !== undefined,
        );
        if (!nonEmpty(key) || extra || addressed) return invalid;
        writes.push({ key, value });
      } else if (
        !extra &&
        (preset === undefined || nonEmpty(preset)) &&
        nonEmpty(placement) &&
        nonEmpty(segment) &&
        nonEmpty(setting)
      ) {
        writes.push({
          key: placementSettingKey({ id: placement, segment }, setting),
          value,
        });
      } else return invalid;
    }
    return { value: writes };
  },
);
const settingNames = {
  type: "array",
  items: { type: "string", minLength: 1 },
  minItems: 1,
  uniqueItems: true,
};
const dealScope = required<DealScope>(
  {
    type: "object",
    minProperties: 1,
    additionalProperties: false,
    properties: { globals: settingNames, placements: settingNames },
  },
  (raw) => {
    if (!isPlainObject(raw) || Object.keys(raw).length === 0)
      return { error: "deal needs globals or placements" };
    const scope: { globals?: string[]; placements?: string[] } = {};
    for (const [key, names] of Object.entries(raw)) {
      if (key !== "globals" && key !== "placements")
        return { error: `unknown deal scope "${key}"` };
      if (
        !Array.isArray(names) ||
        !names.length ||
        !names.every(
          (n): n is string => typeof n === "string" && n.length > 0,
        ) ||
        new Set(names).size !== names.length
      )
        return {
          error: `deal.${key} needs a nonempty list of distinct setting names`,
        };
      scope[key] = names;
    }
    return { value: scope };
  },
);

const composition = required<readonly [string, ...string[]]>(
  { type: "array", minItems: 2, items: { type: "string", minLength: 1 } },
  (v) =>
    Array.isArray(v) &&
    v.length >= 2 &&
    v.every((item): item is string => typeof item === "string" && item !== "")
      ? { value: [v[0]!, ...v.slice(1)] }
      : {
          error: `do must list at least two action names, got ${describeValue(v)}`,
        },
);
const slash = required<SlashLine>(
  { type: "string", pattern: SLASH_LINE_PATTERN },
  (v) => {
    const parsed = parseSlashLine(v);
    return parsed.kind === "refused"
      ? { error: parsed.reason }
      : { value: parsed.line };
  },
);

interface Arm {
  readonly keys: readonly string[];
  readonly json: JsonNode;
  parse(
    ctx: ValidateCtx,
    path: string,
    raw: Record<string, unknown>,
    home: ActionHome,
  ): ActionDecl | null;
}
type Specs = Record<string, ActionField<unknown>>;
type Output<F> = F extends PresentField<infer V> ? V : never;
type AlwaysOutput<F> = F extends
  | { required: true }
  | { fallback: () => unknown }
  ? true
  : false;
export type ParsedActionFields<F extends Specs> = {
  [K in keyof F as AlwaysOutput<F[K]> extends true ? K : never]: Output<F[K]>;
} & {
  [K in keyof F as AlwaysOutput<F[K]> extends true ? never : K]?: Output<F[K]>;
};
type Project<F extends Specs> = (p: ParsedActionFields<F>) => ActionDecl;

function readMembers<F extends Specs>(
  ctx: ValidateCtx,
  path: string,
  raw: Record<string, unknown>,
  home: ActionHome,
  specs: F,
  refine?: (available: Partial<ParsedActionFields<F>>) => void,
): ParsedActionFields<F> | null {
  const out: Record<string, unknown> = {};
  let valid = true;
  for (const [name, spec] of Object.entries(specs)) {
    if (!Object.hasOwn(raw, name) && !spec.required) {
      if ("fallback" in spec) out[name] = spec.fallback();
      continue;
    }
    const value = spec.parse(ctx, path, name, raw, home);
    if (value === undefined) valid = false;
    else out[name] = value;
  }
  // Only required or defaulted fields are guaranteed on success. A
  // refinement can inspect the independently parsed facts even on failure.
  refine?.(out as Partial<ParsedActionFields<F>>);
  return valid ? (out as ParsedActionFields<F>) : null;
}

const animation = {
  ...choice(["reel"], 'must be "reel"'),
  required: false as const,
};

function sharedFields(key: ActionKey):
  | {
      animate: typeof animation;
      on: typeof gestures;
      unavailable: typeof availability;
    }
  | {
      animate: typeof animation;
      on: typeof gestures;
      unavailable: typeof availability;
      layer: DefaultedField<LayerChoice>;
    } {
  const layers = LAYER_CHOICES[key];
  return layers
    ? {
        animate: animation,
        on: gestures,
        unavailable: availability,
        layer: defaulted(
          choice(layers, "must be one of " + layers.join(", ")),
          () => DEFAULT_WRITE_LAYER,
        ),
      }
    : { animate: animation, on: gestures, unavailable: availability };
}

function unknownKeys(
  ctx: ValidateCtx,
  path: string,
  raw: Record<string, unknown>,
  key: ActionKey,
  keys: readonly string[],
) {
  for (const name of Object.keys(raw)) {
    if (keys.includes(name)) continue;
    issue(
      ctx,
      path + "." + name,
      name === "layer" && !LAYER_CHOICES[key]
        ? `a ${key} action writes no config, so it names no layer. Expected only: ${keys.join(", ")}`
        : `Unknown key "${name}" on a ${key} action. Expected only: ${keys.join(", ")}`,
    );
  }
}
// [LAW:single-enforcer] Shared fields join the selected record before either
// interpreter runs. Unknown-key help therefore includes every authored key.
function arm<F extends Specs>(
  key: ActionKey,
  members: F,
  project: Project<F>,
  description?: string,
  refine?: (
    available: Partial<ParsedActionFields<F>>,
    ctx: ValidateCtx,
    path: string,
  ) => void,
): Arm {
  const shared = sharedFields(key);
  const declared: Specs = { ...members, ...shared };
  const keys = Object.keys(declared);
  return {
    keys,
    json: {
      ...objectJson(declared),
      ...(description === undefined ? {} : { description }),
    },
    parse(ctx, path, raw, home) {
      const before = ctx.issues.length;
      unknownKeys(ctx, path, raw, key, keys);
      const extras = readMembers(ctx, path, raw, home, shared);
      const body = readMembers(ctx, path, raw, home, members, (available) =>
        refine?.(available, ctx, path),
      );
      if (body === null || !extras || ctx.issues.length !== before) return null;
      const { on, unavailable, ...layer } = extras;
      return Object.assign(
        {},
        project(body),
        layer,
        on && Object.keys(on).length ? { on } : {},
        unavailable === undefined ? {} : { unavailable },
      );
    },
  };
}

interface Family {
  readonly arms: readonly Arm[];
  select(
    raw: Record<string, unknown>,
    ctx: ValidateCtx,
    path: string,
    home: ActionHome,
  ): Arm | { error: string };
}
function sole(a: Arm): Family {
  return { arms: [a], select: () => a };
}
type MarkerKey = "undo" | "redo" | "back" | "rewind" | "save";
type Marker = { [K in MarkerKey]: Record<K, true> }[MarkerKey];
function marker(member: Marker) {
  const key = Object.keys(member)[0] as MarkerKey;
  return sole(
    arm(
      key,
      { [key]: choice([true], "must be the literal true") },
      () => member,
    ),
  );
}
function writes(key: "set" | "persist"): Family {
  const end = key === "set" ? "set-state" : "set-config";
  const destination = wireField(clickValue, key + " key");
  const address = (value: string) =>
    key === "set" ? { set: value } : { persist: value };
  function source<F extends Specs>(
    name: keyof F & string,
    specs: F,
    project: (p: ParsedActionFields<F>, destination: string) => ActionDecl,
    check?: (value: Partial<ParsedActionFields<F>>) => string | null,
    description?: string,
  ) {
    return {
      name,
      arm: arm(
        key,
        { [key]: destination, ...specs },
        (p) => {
          // The computed key is the required destination field in this record.
          const declared: Record<string, unknown> = p;
          return project(p as ParsedActionFields<F>, declared[key] as string);
        },
        description,
        (available, ctx, path) => {
          const reason = check?.(available as Partial<ParsedActionFields<F>>);
          if (reason) issue(ctx, path + "." + name, reason);
        },
      ),
    };
  }
  const position = {
    anchor: wireField(layoutComponent),
    relation: choice(["before", "after"], 'must be "before" or "after"'),
  };
  const entries = [
    source("to", { to: wireField(clickValue, key + " value") }, (p, v) => ({
      ...address(v),
      to: p.to,
    })),
    source("from", { from: domain(clickValue, end) }, (p, v) => ({
      ...address(v),
      from: p.from,
    })),
    source(
      "min",
      { min: integer, max: integer, by: increment },
      (p, v) => ({ ...address(v), min: p.min, max: p.max, by: p.by }),
      (v) =>
        v.min === undefined || v.max === undefined || v.min < v.max
          ? null
          : `min (${v.min}) must be less than max (${v.max})`,
      "The loader requires min to be less than max.",
    ),
    source("cycle", { cycle: words(2, clickValue, end) }, (p, v) => ({
      ...address(v),
      cycle: p.cycle,
    })),
    ...(key === "set"
      ? [
          source(
            "toggleMember",
            { toggleMember: choice([true], "must be the literal true") },
            (p, set) => ({ set, toggleMember: p.toggleMember }),
          ),
          source(
            "int",
            { int: choice([true], "must be the literal true") },
            (p, set) => ({ set, int: p.int }),
          ),
        ]
      : [
          source(
            "removeSegment",
            { removeSegment: wireField(layoutComponent) },
            (p, persist) => ({ persist, ...p }),
          ),
          source(
            "insertSegment",
            { insertSegment: wireField(layoutComponent), ...position },
            (p, persist) => ({ persist, ...p }),
          ),
          source(
            "insertSegmentFrom",
            { insertSegmentFrom: domain(layoutComponent, end), ...position },
            (p, persist) => ({ persist, ...p }),
          ),
        ]),
  ];
  return {
    arms: entries.map((e) => e.arm),
    select(raw, ctx, path, home) {
      const found = entries.filter((e) => Object.hasOwn(raw, e.name));
      if (found.length === 1) return found[0]!.arm;
      destination.parse(ctx, path, key, raw, home);
      return {
        error: `a ${key} action declares exactly one value source: ${entries.map((e) => e.name).join(", ")}${found.length ? " — found: " + found.map((e) => e.name).join(", ") : ""}`,
      };
    },
  };
}
const presetVerbs = {
  save: arm("preset", { preset: choice(["save"], 'must be "save"') }, (p) => p),
  delete: arm(
    "preset",
    { preset: choice(["delete"], 'must be "delete"'), name: text },
    (p) => p,
  ),
};
const registry = {
  deal: sole(arm("deal", { deal: dealScope }, (p) => p)),
  settings: sole(arm("settings", { settings: settingsWrites }, (p) => p)),
  set: writes("set"),
  persist: writes("persist"),
  copy: sole(arm("copy", { copy: text }, (p) => p)),
  open: sole(arm("open", { open: text }, (p) => p)),
  view: sole(
    arm(
      "view",
      { view: wireField(layoutComponent, "view segment") },
      (p) => p,
      "Open a declared segment in Candybar's scrollable multiline text panel",
    ),
  ),
  reset: sole(
    arm("reset", { reset: wireField(clickValue, "reset key") }, (p) => p),
  ),
  undo: marker({ undo: true }),
  redo: marker({ redo: true }),
  back: marker({ back: true }),
  rewind: marker({ rewind: true }),
  revert: sole(
    arm(
      "revert",
      { revert: choice([true, "look"], 'must be true or "look"') },
      (p) => p,
    ),
  ),
  save: marker({ save: true }),
  preset: {
    arms: Object.values(presetVerbs),
    select(raw) {
      const verb = raw.preset;
      return typeof verb === "string" && Object.hasOwn(presetVerbs, verb)
        ? presetVerbs[verb as keyof typeof presetVerbs]
        : {
            error: `preset must be ${Object.keys(presetVerbs)
              .map((name) => JSON.stringify(name))
              .join(" or ")}, got ${describeValue(verb)}`,
          };
    },
  },
  themeDefault: sole(
    arm(
      "themeDefault",
      { themeDefault: choice(["save"], 'must be "save"') },
      (p) => p,
    ),
  ),
  slash: sole(arm("slash", { slash }, (p) => p)),
  launch: sole(
    arm(
      "launch",
      {
        launch: startableAgent,
      },
      (p) => p,
    ),
  ),
  run: sole(
    arm(
      "run",
      {
        run: programInFile,
        env: defaulted(environment, () => ({})),
        refreshes: defaulted(refresh, () => []),
      },
      ({ run, env, refreshes }) => ({ ...run, env, refreshes }),
    ),
  ),
  do: sole(arm("do", { do: composition }, (p) => p)),
} satisfies Record<ActionKey, Family>;
const keys = Object.keys(registry) as ActionKey[];

// [LAW:parse-dont-validate] Parse option spellings before the source fields
// check uniqueness. A cycle cannot have two positions for the same selection.
function actionSource(
  write: "set" | "persist",
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const key = raw[write];
  if (typeof key !== "string") return raw;
  const spell = actionValueSpelling(write, key);
  if (typeof raw.to === "string") return { ...raw, to: spell(raw.to) };
  const memberField = Array.isArray(raw.cycle) ? "cycle" : "from";
  const members = raw[memberField];
  return Array.isArray(members)
    ? {
        ...raw,
        [memberField]: members.map((m: unknown) =>
          typeof m === "string" ? spell(m) : m,
        ),
      }
    : raw;
}

function validateActionDecl(
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
  home: ActionHome,
): ActionDecl | null {
  if (!isPlainObject(raw)) {
    issue(
      ctx,
      path,
      `${path} must be an action object, got ${describeType(raw)}`,
    );
    return null;
  }
  const present = keys.filter((k) => Object.hasOwn(raw, k));
  if (present.length !== 1) {
    issue(
      ctx,
      path,
      `action must declare exactly one of: ${keys.join(", ")}${present.length > 1 ? " (found: " + present.join(", ") + ")" : ""}`,
    );
    return null;
  }
  const key = present[0]!;
  const family = registry[key];
  const selected = family.select(raw, ctx, path, home);
  if ("error" in selected) {
    readMembers(ctx, path, raw, home, sharedFields(key));
    unknownKeys(ctx, path, raw, key, [
      ...new Set(family.arms.flatMap((a) => a.keys)),
    ]);
    issue(ctx, path, selected.error);
    return null;
  }
  const source =
    key === "set" || key === "persist" ? actionSource(key, raw) : raw;
  return selected.parse(ctx, path, source, home);
}
export function actionsJson(): JsonNode {
  return {
    type: "object",
    additionalProperties: {
      anyOf: Object.values(registry).flatMap((f) => f.arms.map((a) => a.json)),
    },
  };
}

// [LAW:no-silent-failure] A settings write's `preset` once kept it to one
// preset. Per-segment settings are now held by address, so such a write
// reaches every preset placing it. The config still loads, and the bar says
// which action's write widened.
export function unscopedPresetNotices(
  filePath: string,
  source: string,
  json: unknown,
): readonly Advisory[] {
  const actions =
    isPlainObject(json) && isPlainObject(json.actions) ? json.actions : {};
  const lineOf = keyLocator(source);
  return Object.entries(actions).flatMap(([name, action]) => {
    const writes =
      isPlainObject(action) && Array.isArray(action.settings)
        ? action.settings
        : [];
    const scoped = writes.filter(
      (w): w is Record<string, unknown> =>
        isPlainObject(w) && w.preset !== undefined,
    );
    if (scoped.length === 0) return [];
    const line = lineOf(["actions", name]);
    const at = line === undefined ? filePath : `${filePath}:${line}`;
    return [
      advisory(
        ["unscoped-preset", filePath, name],
        `${at}: action "${name}" names a preset (${[...new Set(scoped.map((w) => JSON.stringify(w.preset)))].join(", ")}) on a per-segment settings write, which no longer limits it: the write reaches every preset placing that placement and segment — remove \`preset\``,
      ),
    ];
  });
}
