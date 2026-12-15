import { clickValue, layoutComponent } from "../../click/wire-value.js";
import { QUALIFIED_LOOK } from "../placement-identity.js";
import { IDENTIFIER } from "../ident.js";
// [LAW:types-are-the-program] Per-placement settings at the load boundary
// (brandon-segment-settings-i4n): a segment's `settings` DECLARATION, and the
// two fields a placement in `root` may carry — its `id` and its setting
// values. Structural only: whether a placement's value is one its segment
// declares, and inside that setting's domain, is a question about the MERGED
// config (a file may place a bundled segment), so cross-ref.ts asks it.
// This file changes when the setting grammar does.

import {
  inSettingDomain,
  IMPLIED_SETTINGS,
  RESERVED_IMPLIED_SETTINGS,
  THEME_SETTING,
  EFFECT_SETTING,
  VARIATION_SETTING,
  SHADE_SETTING,
  PALETTE_STYLE_SETTING,
  describeSettingDomain,
  type FixedPlacementSettings,
  type ImpliedSetting,
  PLACEMENT_VARIATIONS,
  PLACEMENT_SHADES,
  type SettingDecl,
  type SettingValue,
} from "../dsl-types.js";
import {
  EFFECT_DOMAIN,
  FOLLOW_BAR,
  placementEffect,
  PLACEMENT_SEAMS,
  PLACEMENT_ENDCAPS,
} from "../../themes/policy.js";
import { isReservedName, RESERVED_NAMESPACES } from "../reserved-names.js";
import {
  issue,
  describeType,
  describeValue,
  isPlainObject,
  type FieldSpec,
  type FieldSpecMap,
  optionalStringSpec,
  record,
  recordJson,
  type ValidateCtx,
} from "./validate-core.js";

// A setting's name is read in a template as `.settings.<name>`, so it must be
// a field name the template engine parses.
const SETTING_NAME = IDENTIFIER;
const SETTING_NAME_JSON = { pattern: SETTING_NAME.source };

const SETTING_VALUE_JSON = {
  anyOf: [{ type: "boolean" }, { type: "string" }, { type: "integer" }],
};

const SETTING_DECL_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["label", "domain", "default"],
  properties: {
    label: { type: "string", pattern: "^[^\\n\\r]+$" },
    domain: {
      anyOf: [
        { const: "bool" },
        {
          type: "array",
          items: clickValue.json,
          minItems: 1,
          uniqueItems: true,
        },
        {
          type: "object",
          additionalProperties: false,
          required: ["min", "max"],
          properties: {
            min: { type: "integer" },
            max: { type: "integer" },
            step: { type: "integer", minimum: 1 },
            atLeast: { type: "string", ...SETTING_NAME_JSON },
          },
        },
      ],
    },
    default: SETTING_VALUE_JSON,
  },
};

const DECL_KEYS = ["label", "domain", "default"];
const RANGE_KEYS = ["min", "max", "step", "atLeast"];

// [LAW:parse-dont-validate] The authored domain, parsed into the arm of
// SettingDecl it names and stamped with that arm's `kind`, so no reader asks
// its shape again. `undefined` means an issue was pushed.
function parseDomain(
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
): SettingDecl["domain"] | undefined {
  if (raw === "bool") return { kind: "bool" };
  if (Array.isArray(raw)) {
    const words = raw.filter((m): m is string => typeof m === "string");
    if (raw.length === 0 || words.length !== raw.length) {
      return issue(
        ctx,
        path,
        `a list domain must be a non-empty list of words, got ${JSON.stringify(raw)}`,
      );
    }
    if (new Set(words).size !== words.length) {
      return issue(
        ctx,
        path,
        `a list domain names each word once, got ${JSON.stringify(raw)}`,
      );
    }
    // [LAW:no-silent-failure] A word is a deliverable set-state value —
    // configure mode's control writes it on the wire, which rejects empty
    // values and splits on "/" — and display text spliced into a template
    // string, which a newline would leave unterminated. The rule preset names
    // keep (presets.ts), for the same two reasons.
    const unwritable = words.filter((w) => clickValue.parse(w) === null);
    if (unwritable.length > 0) {
      return issue(
        ctx,
        path,
        `a list domain's words ${clickValue.rule} — configure mode writes each on the set-state wire — got ${JSON.stringify(unwritable)}`,
      );
    }
    return { kind: "words", words };
  }
  if (isPlainObject(raw)) {
    const { min, max, step = 1, atLeast } = raw;
    const extra = Object.keys(raw).filter((k) => !RANGE_KEYS.includes(k));
    if (
      extra.length === 0 &&
      Number.isInteger(min) &&
      Number.isInteger(max) &&
      (min as number) <= (max as number) &&
      Number.isInteger(step) &&
      (step as number) >= 1 &&
      (atLeast === undefined || typeof atLeast === "string")
    ) {
      return {
        kind: "range",
        min: min as number,
        max: max as number,
        step: step as number,
        ...(atLeast !== undefined && { atLeast }),
      };
    }
    return issue(
      ctx,
      path,
      `a range domain is { min, max, step?, atLeast? } with integers min ≤ max, a whole step ≥ 1, and atLeast naming another range setting, got ${JSON.stringify(raw)}`,
    );
  }
  return issue(
    ctx,
    path,
    `domain must be "bool", a list of words, or { min, max }, got ${describeValue(raw)}`,
  );
}

function parseSettingDecl(
  ctx: ValidateCtx,
  path: string,
  raw: unknown,
): SettingDecl | undefined {
  if (!isPlainObject(raw)) {
    return issue(
      ctx,
      path,
      `${path} must be { label, domain, default }, got ${describeType(raw)}`,
    );
  }
  for (const key of Object.keys(raw)) {
    if (!DECL_KEYS.includes(key)) {
      issue(
        ctx,
        `${path}.${key}`,
        `Unknown setting key "${key}". Expected one of: ${DECL_KEYS.join(", ")}`,
      );
    }
  }
  const { label } = raw;
  const labelOk =
    typeof label === "string" && label.length > 0 && !/[\n\r]/.test(label);
  if (!labelOk) {
    issue(
      ctx,
      `${path}.label`,
      `a setting needs a one-line, non-empty "label" — the name its control shows, spliced into a synthesized template string — got ${describeValue(label)}`,
    );
  }
  const domain = parseDomain(ctx, `${path}.domain`, raw.domain);
  if (!labelOk || domain === undefined) return undefined;
  // The arm is chosen by the parsed domain; the default is admitted only when
  // it is a member, which is what makes the arm's default type true.
  const decl = { label, domain, default: raw.default } as SettingDecl;
  if (!isSettingValue(raw.default) || !inSettingDomain(decl, raw.default)) {
    return issue(
      ctx,
      `${path}.default`,
      `default must be ${describeSettingDomain(decl)}, got ${describeValue(raw.default)}`,
    );
  }
  return decl;
}

export function isSettingValue(v: unknown): v is SettingValue {
  return (
    typeof v === "boolean" || typeof v === "string" || typeof v === "number"
  );
}

// How a placement sets each implied setting, for the refusal of a segment that
// declares one. Keyed by every implied setting, so a new one is a compile error
// here until its refusal says how.
const IMPLIED_HINTS: Readonly<Record<ImpliedSetting, string>> = {
  theme: `its default for this segment is segments.<name>.palette, and a placement sets its own with settings: { ${THEME_SETTING}: "<theme>" }`,
  effect: `set it on the placement with settings: { ${EFFECT_SETTING}: "wheel+shimmer" }. It accepts ${EFFECT_DOMAIN.placement.description}`,
  seam: "set settings.seam on the placement to choose its outgoing join",
  leftEndcap: "set settings.leftEndcap on the placement",
  rightEndcap: "set settings.rightEndcap on the placement",
  variation: `set it on the placement with settings: { ${VARIATION_SETTING}: "duo" }, or "${FOLLOW_BAR}" to follow the bar's`,
  shade: `set it on the placement with settings: { ${SHADE_SETTING}: "light" }, or "${FOLLOW_BAR}" to follow the bar's`,
  paletteStyle:
    "set settings.paletteStyle on the placement to a named palette style",
};

function isImplied(name: string): name is ImpliedSetting {
  return (RESERVED_IMPLIED_SETTINGS as readonly string[]).includes(name);
}

// A segment's `settings` block: name → declaration.
export function settingsDeclSpec(): FieldSpec<
  Readonly<Record<string, SettingDecl>>
> {
  return {
    required: false,
    json: {
      type: "object",
      propertyNames: {
        ...SETTING_NAME_JSON,
        not: { enum: [...RESERVED_IMPLIED_SETTINGS] },
      },
      additionalProperties: SETTING_DECL_JSON,
    },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (v === undefined) return undefined;
      const at = `${path}.${field}`;
      if (!isPlainObject(v)) {
        return issue(
          ctx,
          at,
          `${at} must be an object of name → { label, domain, default }, got ${describeType(v)}`,
        );
      }
      const out = Object.create(null) as Record<string, SettingDecl>;
      for (const [name, decl] of Object.entries(v)) {
        if (!SETTING_NAME.test(name)) {
          issue(
            ctx,
            `${at}.${name}`,
            `setting name "${name}" is read as .settings.${name} in a template, so it must be an identifier (letters, digits, _; not starting with a digit)`,
          );
          continue;
        }
        // [LAW:one-source-of-truth] Every placement already has the implied
        // settings (settingsOf); a declaration of its own would be a second one.
        if (isImplied(name)) {
          issue(
            ctx,
            `${at}.${name}`,
            `setting "${name}" is one every placement already has — ${IMPLIED_HINTS[name]}`,
          );
          continue;
        }
        const parsed = parseSettingDecl(ctx, `${at}.${name}`, decl);
        if (parsed !== undefined) out[name] = parsed;
      }
      return out;
    },
  };
}

// A placement's `id`. It rides the click wire inside a layout-op token, whose
// delimiters are `/` and `:` (layout-ops.ts), so it may hold neither; and it
// may not sit in a namespace synthesis mints its own placements under, whose
// ids are their reserved segment names — an authored id there would be a
// second placement under one id in the synthesized tree, which the per-tree
// count (cross-ref) runs too early to see.
const RESERVED_ID_JSON = RESERVED_NAMESPACES.map((ns) =>
  ns.replace(/\./g, "\\."),
).join("|");
export function placementIdSpec(): FieldSpec<string> {
  return {
    required: false,
    json: {
      ...layoutComponent.json,
      not: { pattern: `^(?:${RESERVED_ID_JSON})` },
    },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (v === undefined) return undefined;
      if (
        typeof v === "string" &&
        layoutComponent.parse(v) !== null &&
        !isReservedName(v)
      )
        return v;
      return issue(
        ctx,
        `${path}.${field}`,
        `a placement "id" ${layoutComponent.rule}, outside the reserved ${RESERVED_NAMESPACES.map((ns) => `"${ns}"`).join(", ")} namespaces, got ${describeValue(v)}`,
      );
    },
  };
}

const impliedProperties = {
  [PALETTE_STYLE_SETTING]: {
    ...clickValue.json,
    description:
      "A named palette style for this placement's base theme. Use bar for its inherited palette, or style:bar for a style named bar.",
    examples: [FOLLOW_BAR, "vivid", "style:bar"],
  },
  [EFFECT_SETTING]: {
    type: "string",
    description: `Use ${EFFECT_DOMAIN.placement.description}.`,
    examples: [FOLLOW_BAR, "wheel+shimmer"],
    anyOf: EFFECT_DOMAIN.placement.schema,
  },
};

// [LAW:one-source-of-truth] The fixed cells have only the implied settings.
// Config-dependent names are checked against the merged catalogue in cross-ref.
const fixedFields = {
  ...impliedProperties,
  variation: { type: "string", enum: PLACEMENT_VARIATIONS },
  shade: { type: "string", enum: PLACEMENT_SHADES },
  leftEndcap: { type: "string", enum: PLACEMENT_ENDCAPS },
  rightEndcap: { type: "string", enum: PLACEMENT_ENDCAPS },
  seam: { type: "string", enum: PLACEMENT_SEAMS },
  theme: { type: "string" },
} satisfies Record<ImpliedSetting, object>;

const effectValue = (ctx: ValidateCtx, path: string, value: unknown) =>
  (typeof value === "string" ? placementEffect(value) : null) ??
  issue(
    ctx,
    path,
    `a placement's effect must be ${EFFECT_DOMAIN.placement.description}, got ${describeValue(value)}`,
  );

export function fixedPlacementSettingsSpec(): FieldSpec<FixedPlacementSettings> {
  const schema = {
    noun: "fixed placement setting",
    fields: Object.fromEntries<FieldSpec<string>>(
      IMPLIED_SETTINGS.map((name) => [
        name,
        {
          ...optionalStringSpec(),
          json: fixedFields[name],
          ...(name === EFFECT_SETTING && {
            parse: (
              ctx: ValidateCtx,
              path: string,
              field: string,
              raw: Record<string, unknown>,
            ) =>
              raw[field] === undefined
                ? undefined
                : effectValue(ctx, `${path}.${field}`, raw[field]),
          }),
        },
      ]),
    ) as FieldSpecMap<FixedPlacementSettings>,
  };
  return {
    required: false,
    json: recordJson(schema),
    parse: (ctx, path, field, raw) =>
      raw[field] === undefined
        ? undefined
        : (record<FixedPlacementSettings>(
            ctx,
            schema,
            `${path}.${field}`,
            raw[field],
          ) ?? undefined),
  };
}

// The implied effect setting has the same domain on every placement, so
// its spelling can be resolved while reading the file. The merged segment
// supplies the declarations and domains for its own settings.
export function placementSettingsSpec(): FieldSpec<
  Readonly<Record<string, SettingValue>>
> {
  return {
    required: false,
    json: {
      type: "object",
      propertyNames: {
        anyOf: [SETTING_NAME_JSON, { enum: Object.values(QUALIFIED_LOOK) }],
      },
      properties: {
        [QUALIFIED_LOOK.paletteStyle]: impliedProperties[PALETTE_STYLE_SETTING],
        [EFFECT_SETTING]: impliedProperties[EFFECT_SETTING],
      },
      additionalProperties: SETTING_VALUE_JSON,
    },
    parse: (ctx, path, field, raw) => {
      const v = raw[field];
      if (v === undefined) return undefined;
      const at = `${path}.${field}`;
      if (!isPlainObject(v)) {
        return issue(
          ctx,
          at,
          `a placement's "settings" must be an object of setting name → value, got ${describeType(v)}`,
        );
      }
      const out = Object.create(null) as Record<string, SettingValue>;
      for (const [name, value] of Object.entries(v)) {
        if (name === EFFECT_SETTING) {
          const selection = effectValue(ctx, `${at}.${name}`, value);
          if (selection !== undefined) out[name] = selection;
        } else if (isSettingValue(value)) out[name] = value;
        else
          issue(
            ctx,
            `${at}.${name}`,
            `setting "${name}" must be a boolean, a word, or a number, got ${describeType(value)}`,
          );
      }
      return out;
    },
  };
}
