// [LAW:types-are-the-program] The globals schema: a fixed set of string fields
// plus a validated palette name, declared as DATA and interpreted by the record
// engine. A field is added or removed as a row of GLOBAL_FIELDS
// (src/config/globals-fields.ts); this file derives its schema from the rows.

import type { Globals, PresetDecl, ThemeDefault } from "../dsl-types.js";
import {
  GLOBAL_FIELDS,
  THEME_DEFAULT_FIELDS,
  settingGroup,
} from "../globals-fields.js";
import { isExpression, oneOf } from "../../themes/policy.js";
import {
  describeType,
  isPlainObject,
  record,
  recordJson,
  type FieldSpec,
  type FieldSpecMap,
  type JsonNode,
  type RecordSchema,
  type ValidateCtx,
} from "./validate-core.js";
import { findKeyLine } from "./diagnostics.js";

// [LAW:one-source-of-truth] THE globals field specs, read off the globals
// rows (src/config/globals-fields.ts). Both top-level and preset globals
// parse the same field syntax, including core settings in older presets.
const GLOBALS_FIELDS = Object.fromEntries(
  Object.entries(GLOBAL_FIELDS).map(([field, row]) => [field, row.spec]),
) as FieldSpecMap<Globals>;

// [LAW:one-source-of-truth] A globals FRAGMENT — a delta layered over the
// config's own globals at render time — may not carry `preset`: which preset is
// active has exactly one authority (session pick over globals.preset over the
// floor), and a fragment re-selecting a preset would be a second one, and a
// cyclic one. An author who writes it deserves to be told WHY, not handed a
// bare unknown-key message.
//
// [LAW:one-type-per-behavior] Every field a preset's fragment refuses is
// refused by this one spec, with its own description and message as data.
function fragmentRejection(
  description: string,
  message: (at: string) => string,
): FieldSpec<string> {
  return {
    required: false,
    // Always-fail: JSON Schema's `not: {}` matches nothing, so an editor flags
    // the key at the same moment the validator does.
    json: { not: {}, description: `not allowed here — ${description}` },
    parse: (ctx, path, field, raw) => {
      if (raw[field] !== undefined) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message: message(`${path}.${field}`),
          line: findKeyLine(ctx.source, [...path.split("."), field]),
        });
      }
      return undefined;
    },
  };
}

const PRESET_REJECTION: FieldSpec<string> = fragmentRejection(
  "a preset cannot select a preset",
  (at) =>
    `${at}: a preset cannot select a preset. Which preset is active is ` +
    `resolved once, as session pick over globals.preset over "default"; a fragment ` +
    `naming another would be a second authority over that. ` +
    `Set the default arrangement in the top-level globals.preset instead.`,
);

const MENU_GLYPH_REJECTION: FieldSpec<string> = fragmentRejection(
  "a preset cannot change the settings menu glyph",
  (at) =>
    `${at}: a preset cannot change the settings menu glyph — one menu is shared by ` +
    `every preset. Set it in the top-level globals.menuGlyph instead.`,
);

// [LAW:types-are-the-program] A rung that decides by NAME only: a rule can
// occupy only the config-default rung (`resolveSelection`, themes/policy.ts), so
// a rule anywhere else would name nothing and fall through in silence
// (brandon-themes-owl). The same field spec with the rule shape refused, so the
// loader accepts no shape the render declines to settle — `isExpression` is the
// one predicate on both sides.
function nameOnlySpec(
  spec: FieldSpec<string>,
  subject: string,
  why: string,
): FieldSpec<string> {
  return {
    ...spec,
    json: { ...spec.json, not: { pattern: "\\{\\{" } },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (typeof v === "string" && isExpression(v)) {
        ctx.issues.push({
          path: `${path}.${field}`,
          message:
            `${path}.${field}: a rule is not allowed here — ${subject} ${why}, ` +
            `so it names a value. Write the rule ` +
            `in globals.${field} (or a preset's globals.${field}) instead.`,
          line: findKeyLine(ctx.source, [...path.split("."), field]),
        });
        return undefined;
      }
      return spec.parse(ctx, path, field, raw);
    },
  };
}

export const GLOBALS_SCHEMA: RecordSchema<Globals> = {
  noun: "globals key",
  fields: GLOBALS_FIELDS,
};

// [LAW:one-source-of-truth] Each forbidden preset field has one diagnostic
// shared by the loader and the schema.
const PRESET_FRAGMENT_REJECTIONS = {
  preset: PRESET_REJECTION,
  menuGlyph: MENU_GLYPH_REJECTION,
};

export const PRESET_GLOBALS_SCHEMA: RecordSchema<Globals> = {
  noun: "preset globals key",
  fields: { ...GLOBALS_FIELDS, ...PRESET_FRAGMENT_REJECTIONS },
};

// Older configurations can still address core fields inside presets, for
// example when an authored reset removes a legacy renderer entry.
export function isPresetGlobalsField(key: string): key is keyof Globals {
  return isGlobalsField(key) && !(key in PRESET_FRAGMENT_REJECTIONS);
}

// [LAW:single-enforcer] Only settings a preset can apply belong in a copy.
export function isPresetSetting(
  key: string,
): key is keyof NonNullable<PresetDecl["globals"]> {
  return isPresetGlobalsField(key) && settingGroup(key) !== "core";
}

// [LAW:one-source-of-truth] A theme's default look (candybar-theme-colours-
// 6fq5.ix8) is the SAME field table cut to THEME_DEFAULT_FIELDS, so its shade
// and variation accept exactly the members `globals` does, and the record
// engine refuses any other key. Its style is a name only: the rung sits under
// the config's globals, and a rule is something only a render can settle — a
// theme's default is a choice made once, by name. Whether that name is a
// declared style is cross-ref's (it needs the merged `styles` block).
export const THEME_DEFAULT_SCHEMA: RecordSchema<ThemeDefault> = {
  noun: "theme default key",
  fields: {
    ...(Object.fromEntries(
      THEME_DEFAULT_FIELDS.map((f) => [f, GLOBALS_FIELDS[f]]),
    ) as FieldSpecMap<ThemeDefault>),
    style: nameOnlySpec(
      GLOBALS_FIELDS.style,
      "a theme's default",
      "is the look that theme wears by name",
    ),
  },
};

// `themeDefaults:` — theme name → that theme's default look. A key must name
// an installed theme: a default for a theme nothing installs could never
// apply, and silently carrying it would hide the typo [LAW:no-silent-failure].
export function validateThemeDefaults(
  ctx: ValidateCtx,
  raw: unknown,
): Readonly<Record<string, ThemeDefault>> {
  if (!isPlainObject(raw)) {
    ctx.issues.push({
      path: "themeDefaults",
      message: `themeDefaults must be an object mapping theme names to { shade, variation, style }, got ${describeType(raw)}`,
      line: findKeyLine(ctx.source, ["themeDefaults"]),
    });
    return {};
  }
  const out: Record<string, ThemeDefault> = {};
  for (const [theme, value] of Object.entries(raw)) {
    const path = `themeDefaults.${theme}`;
    if (!ctx.allowedPalettes.has(theme)) {
      ctx.issues.push({
        path,
        message: `${path}: "${theme}" is not an installed theme. Expected ${oneOf([...ctx.allowedPalettes].sort())}`,
        line: findKeyLine(ctx.source, ["themeDefaults", theme]),
      });
      continue;
    }
    const parsed = record(ctx, THEME_DEFAULT_SCHEMA, path, value);
    if (parsed !== null) out[theme] = parsed;
  }
  return out;
}

// [LAW:one-source-of-truth] The schema emitter over the same declaration —
// shape only; which names are installed themes is the loader's to check, as
// for `globals.palette`.
export function themeDefaultsJson(): JsonNode {
  return {
    type: "object",
    additionalProperties: recordJson(THEME_DEFAULT_SCHEMA),
  };
}

// An absent globals block is the empty default (no issue); a non-object is a
// reported error that recovers to the empty default, since parseDslConfig throws
// once any issue exists so the recovery value never renders [LAW:no-silent-failure].
// `path` is explicit because the same schema validates the top-level `globals:`
// block and a preset's nested one, and a diagnostic must name where it actually is.
export function validateGlobals(
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
): Globals {
  if (raw === undefined) return {};
  return record(ctx, GLOBALS_SCHEMA, path, raw) ?? {};
}

// The preset-scoped twin: same interpreter, the schema that rejects `preset`.
export function validatePresetGlobals(
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
): NonNullable<PresetDecl["globals"]> {
  const parsed = record(ctx, PRESET_GLOBALS_SCHEMA, path, raw) ?? {};
  return Object.fromEntries(
    Object.entries(parsed).filter(([key]) => isPresetSetting(key)),
  );
}

// [LAW:one-source-of-truth] The schema emitter derives from the SAME declaration
// the validator interprets — `globals` emit is `recordJson(GLOBALS_SCHEMA)`,
// symmetric to `validateGlobals` calling `record(GLOBALS_SCHEMA)`.
export function globalsJson(): JsonNode {
  return recordJson(GLOBALS_SCHEMA);
}

export function presetGlobalsJson(): JsonNode {
  return recordJson(PRESET_GLOBALS_SCHEMA);
}

// [LAW:one-source-of-truth] THE membership check for "is this a real Globals
// field" — derived from GLOBALS_FIELDS, the same declaration
// validateGlobals/globalsJson interpret, so a `persist`/`reset` action's
// target key is checked against exactly the field set a hand-authored
// `globals: {...}` block would be. Used by cross-ref.ts (candybar-config-
// engine-71o.2) to catch a typo'd persist target at config-load time instead
// of a confusing click-time "invariant broken" error.
const GLOBALS_FIELD_NAMES: ReadonlySet<string> = new Set(
  Object.keys(GLOBALS_FIELDS),
);
export function isGlobalsField(key: string): key is keyof Globals {
  return GLOBALS_FIELD_NAMES.has(key);
}

export function listGlobalsFieldNames(): readonly string[] {
  return [...GLOBALS_FIELD_NAMES];
}

// [LAW:types-are-the-program] Every NUMERIC globals field with the value that
// renders when a config declares none — its row's floor — so a numeric field
// never silently seeds a stepper from `min` (the bug this table exists to
// prevent). A numeric field is one whose row ranges integers.
const NUMERIC_GLOBALS_FLOORS: ReadonlyMap<string, number> = new Map(
  Object.entries(GLOBAL_FIELDS).flatMap(([field, row]) =>
    "floor" in row && typeof row.floor === "number"
      ? [[field, row.floor] as const]
      : [],
  ),
);

// [LAW:single-enforcer] THE seed for a bounded stepper over a globals field:
// the value `globals` holds, or the field's floor when it holds none. Callers
// pass the globals the bar renders under the session's preset (step-config via
// configKeySeed, over presetGlobals), so a durable stepper never silently starts
// from `min` nor from a top-level value that preset shadows.
export function numericGlobalsSeeds(
  globals: Globals,
): ReadonlyMap<string, number> {
  const seeds = new Map<string, number>();
  for (const [field, floor] of NUMERIC_GLOBALS_FLOORS) {
    const declared = globals[field as keyof Globals];
    seeds.set(field, typeof declared === "number" ? declared : floor);
  }
  return seeds;
}
