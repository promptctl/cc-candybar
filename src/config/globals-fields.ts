// [LAW:one-source-of-truth][LAW:locality-or-seam] THE declaration of every
// `globals` field (candybar-theme-colours-6fq5.11l): one row each, saying what
// differs about it — how the loader reads it, the values a control ranges, its
// floor, and, for a setting the bar offers a control for, its label, the place
// in the settings menu it sits and what its list previews. Everything that
// carries a field derives from its row: the `Globals` type (dsl-types.ts), the
// loader's schema (loader/globals.ts), the resolution and `EffectiveGlobals`
// (effective-globals.ts), the settings table (setting-projections.ts) and the
// menu's places, the payload's `.effective` fields and the inputs that read
// them, the named option domains, a persist write's JSON5 spelling and a
// draft's session spelling. Adding a setting is a row here, the code that
// consumes its value, and its own tests.
//
// [LAW:types-are-the-program] A row is discriminated by how the field
// resolves, which is the one thing about a field its carriers branch on:
// - `text`: free text no control shape fits, read by its consumer from the
//   config alone;
// - `config`: a value the config file alone sets (no session pick), resolved
//   staged › config › floor and published as `<field>.effective`;
// - `session`: a setting the bar controls, resolved staged › session pick ›
//   config › floor through the one generic fold;
// - `selection`: a setting whose domain is per-config or whose config rung may
//   hold a rule (theme, style, effect, preset) — each has a fold of its own in
//   resolveEffectiveGlobals, and this row carries the rest of what it is.
//
// [LAW:one-way-deps] It sits below everything that derives from it: it imports
// the loader's spec builders and the themes vocabulary, and only types from the
// menu and the control generator.

import {
  ANIMATION_SPEED_NAMES,
  COLOR_COMPATIBILITIES,
  type AnimationSpeedName,
  EFFECT_DOMAIN,
  ENDCAPS_SHAPES,
  PADDING_RANGE,
  SHADE_NAMES,
  TRIAL_SHADE_NAMES,
  TRIAL_VARIATION_NAMES,
  VARIATION_NAMES,
  isExpression,
  parseSessionBoolean,
  parseSessionInt,
  type ColorCompatibility,
} from "../themes/policy.js";
import {
  describeValue,
  issue,
  optionalBooleanSpec,
  optionalEnum,
  optionalEnumSpec,
  optionalIntSpec,
  optionalStringField,
  optionalStringSpec,
  validatePaletteName,
  type FieldSpec,
} from "./loader/validate-core.js";
import { findKeyLine } from "./loader/diagnostics.js";
import { DISCLOSURE_GLYPH_CLOSE, DOOR_CLOSE_GLYPH } from "./disclosure.js";
import {
  DEFAULT_RENDERER,
  ENGINE_NAMES,
  type RendererEngine,
  DEFAULT_WINDOW_PLACEMENT,
  RENDERERS,
  RENDERER_NAMES,
  RENDERER_GLYPH,
  RENDERER_SETTING,
  rendererOf,
  WINDOW_PLACEMENTS,
  type Renderer,
} from "./lanes.js";
import type {
  DomainLibrary,
  LibraryEntry,
  OptionLabel,
} from "./option-domain.js";
import { SETTINGS_NS } from "./reserved-names.js";
import type { ControlDomain } from "./setting-control.js";
import type { SettingRange, TemplateVarDecl } from "./dsl-types.js";
import { MENU_TIMEOUT_DEFAULT, MENU_TIMEOUT_RANGE } from "./menu-timeout.js";
import type { Place, PreviewName } from "./menu-places.js";

// ─── What a row says ─────────────────────────────────────────────────────────

// How a setting the bar controls is shown in the settings menu: what its
// control is called, where it sits, and the rows hung under its list of
// options while that list is open, each showing what the option in force does
// to the bar.
export interface Control {
  readonly label: string;
  readonly place: Place;
  // Which of its place's lines the control sits on, from 0. A place laid
  // vertically draws each line as a row; one laid across runs them together.
  readonly line: number;
  readonly previews: readonly PreviewName[];
  // The template variable saying why the session the menu draws for cannot
  // act on the control, rendering "" where it can; absent for a control every
  // session may turn. The menu declares it, and the control's actions name it. [LAW:dataflow-not-control-flow] A control is drawn either way:
  // one that cannot act draws its clicks without links and says why, so a
  // reader learns what it needs instead of finding it gone.
  readonly unavailable?: TemplateVarDecl;
}

// The values a session-resolved field ranges, one arm per primitive: a flag, a
// bounded integer, or a closed list of words. A per-config or theme domain is a
// `selection`'s, so it is not representable here.
type ValueDomain<T> = [T] extends [boolean]
  ? "bool"
  : [T] extends [number]
    ? SettingRange
    : { readonly from: readonly T[] };

export interface NamedDomain {
  readonly name: string;
  readonly members: readonly string[];
  // A catalogue's groups and a line per member, when its picker lays it out
  // as one described row per option (option-domain.ts).
  readonly library?: DomainLibrary;
  readonly labelOf?: OptionLabel;
}

interface Valued<T> {
  readonly spec: FieldSpec<T>;
  readonly domain: ValueDomain<T>;
  // What renders when no rung above decides.
  readonly floor: T;
  // [LAW:parse-dont-validate] A SessionState string to this field's value, or
  // null for one it does not admit — a stale entry falls through to the
  // config's own value. Built from `domain` by the row constructors below, so
  // a pick is admitted by exactly the members the loader accepts.
  readonly parse: (raw: string) => T | null;
  // The domain under the name an author's `from:` may give it (`"shades"`),
  // registered by option-domain.ts. Absent for a domain no author needs by
  // name.
  readonly optionDomain?: NamedDomain;
}

export interface TextRow<T> {
  readonly kind: "text";
  readonly spec: FieldSpec<T>;
}
export interface ConfigRow<T> extends Valued<T> {
  readonly kind: "config";
}
export interface SessionRow<T, D extends boolean = boolean> extends Valued<T> {
  readonly kind: "session";
  readonly control: Control;
  // Whether a theme's default look may carry it (themeDefaults:, ix8).
  readonly themeDefault: D;
}
// The loader and the writer share one lift: it admits a literal selection
// exactly as written, or gives the reason it can't.
interface SelectionSpec extends FieldSpec<string> {
  readonly lift: (raw: string) => FileValue<string>;
}
const verbatimSelection = (spec: FieldSpec<string>): SelectionSpec => ({
  ...spec,
  lift: (value) => ({ value }),
});
export interface SelectionRow<
  S extends string = string,
  D extends boolean = boolean,
> {
  readonly kind: "selection";
  // The SessionState key a pick writes, which is also the setting's name —
  // the field's own name unless history made them differ (`palette` is
  // `theme` in the session).
  readonly sessionKey: S;
  readonly spec: SelectionSpec;
  readonly domain: ControlDomain;
  readonly control: Control;
  readonly themeDefault: D;
}

export type FieldRow =
  | TextRow<string>
  | ConfigRow<string>
  | SessionRow<string>
  | SessionRow<number>
  | SessionRow<boolean>
  | SelectionRow;

// ─── Row constructors: each builds the loader's spec, the control's domain and
// the session parse from ONE literal, so the three cannot admit different
// values ──────────────────────────────────────────────────────────────────────

const control = (
  label: string,
  place: Place,
  {
    line = 0,
    previews = [],
    unavailable,
  }: Partial<Pick<Control, "line" | "previews" | "unavailable">> = {},
): Control => ({
  label,
  place,
  line,
  previews,
  ...(unavailable === undefined ? {} : { unavailable }),
});

// What a domain's lists ask of each member, asked with the member itself.
interface MemberFacets<T extends string> {
  readonly labelOf?: (option: T) => string;
  readonly library?: {
    readonly groups: DomainLibrary["groups"];
    readonly entry: (option: T) => LibraryEntry;
  };
}

const enumValues = <T extends string>(
  members: readonly T[],
  optionDomain?: string,
  { labelOf, library }: MemberFacets<T> = {},
) => {
  const parse = (raw: string): T | null =>
    members.find((member) => member === raw) ?? null;
  // [LAW:parse-dont-validate] A domain's lists hand its callbacks its own
  // members; anything else is a wiring fault, said where it happens.
  const member = (raw: string): T => {
    const found = parse(raw);
    if (found === null)
      throw new Error(`"${raw}" is not one of ${members.join(", ")}`);
    return found;
  };
  return {
    spec: optionalEnumSpec(members),
    domain: { from: members } as ValueDomain<T>,
    parse,
    ...(optionDomain !== undefined && {
      optionDomain: {
        name: optionDomain,
        members,
        ...(labelOf !== undefined && {
          labelOf: (option: string) => labelOf(member(option)),
        }),
        ...(library !== undefined && {
          library: {
            groups: library.groups,
            entry: (option: string) => library.entry(member(option)),
          },
        }),
      },
    }),
  };
};

// A member still on trial shows marked 🧪, in every list of its domain.
const markTrials =
  (trials: readonly string[]): OptionLabel =>
  (option) =>
    trials.includes(option) ? `🧪 ${option}` : option;

const boolValues = {
  spec: optionalBooleanSpec(),
  domain: "bool" as const,
  parse: parseSessionBoolean,
};

const intValues = (range: SettingRange) => ({
  spec: optionalIntSpec(range),
  domain: range,
  parse: (raw: string): number | null => parseSessionInt(raw, range),
});

function enumSetting<T extends string, const D extends boolean = false>(
  members: readonly T[],
  floor: NoInfer<T>,
  shown: Control,
  extra: {
    readonly optionDomain?: string;
    readonly library?: MemberFacets<T>["library"];
    readonly labelOf?: MemberFacets<T>["labelOf"];
    readonly themeDefault?: D;
  } = {},
): SessionRow<T, D> {
  return {
    kind: "session",
    ...enumValues(members, extra.optionDomain, {
      library: extra.library,
      labelOf: extra.labelOf,
    }),
    floor,
    control: shown,
    themeDefault: (extra.themeDefault ?? false) as D,
  };
}

function boolSetting(
  floor: boolean,
  shown: Control,
): SessionRow<boolean, false> {
  return {
    kind: "session",
    ...boolValues,
    floor,
    control: shown,
    themeDefault: false,
  };
}

function intSetting(
  range: SettingRange,
  floor: number,
  shown: Control,
): SessionRow<number, false> {
  return {
    kind: "session",
    ...intValues(range),
    floor,
    control: shown,
    themeDefault: false,
  };
}

function selection<const S extends string, const D extends boolean = false>(
  sessionKey: S,
  spec: SelectionSpec,
  domain: ControlDomain,
  shown: Control,
  extra: { readonly themeDefault?: D } = {},
): SelectionRow<S, D> {
  return {
    kind: "selection",
    sessionKey,
    spec,
    domain,
    control: shown,
    themeDefault: (extra.themeDefault ?? false) as D,
  };
}

const text = (spec: FieldSpec<string>): TextRow<string> => ({
  kind: "text",
  spec,
});

// ─── The specs a row needs beyond the shared builders ───────────────────────

// [LAW:types-are-the-program] Closed enum like `endcaps`, plus one
// migration-pointing rejection: "auto" was the LEGACY default, so migrating
// configs will carry it — but the daemon runs detached, so rich-js env
// detection would downsample against the daemon's terminal, not the client's.
// Rather than ship that silent lie [LAW:no-silent-failure], "auto" is outside
// the ColorCompatibility domain and gets an error that says why. The json emit
// and the membership check derive from the same COLOR_COMPATIBILITIES literal.
const colorCompatibilitySpec: FieldSpec<ColorCompatibility> = {
  required: false,
  json: { enum: [...COLOR_COMPATIBILITIES] },
  parse: (ctx, path, field, raw) => {
    if (raw[field] === "auto") {
      ctx.issues.push({
        path: `${path}.${field}`,
        message:
          `${path}.${field}: "auto" is not supported — the render daemon runs detached, ` +
          `so terminal detection would read the daemon's environment, not your terminal's. ` +
          `Pick an explicit depth: ${COLOR_COMPATIBILITIES.join(", ")}`,
        line: findKeyLine(ctx.source, [...path.split("."), field]),
      });
      return undefined;
    }
    return optionalEnum(ctx, path, raw, field, COLOR_COMPATIBILITIES);
  },
};

// [LAW:types-are-the-program] `globals.palette` admits a NAME or a RULE
// (brandon-themes-dzl). A template there names no theme — it names how to choose
// one per render — so there is nothing for the name check to check; its own
// well-formedness is checked where every other template's is (parsed eagerly by
// registerDslConfig, so a malformed one is still a LOAD error), and its result
// is decided per render, where a name outside the theme slot's domain is the
// floor, reported (`decideRuleResult`).
//
// [LAW:one-type-per-behavior] A spec of its own rather than a flag on the shared
// `paletteSpec`, because the two slots genuinely differ in behaviour: a
// segment's `palette:` is the default of its placements' `theme` setting, whose
// domain holds theme NAMES, so a rule there must stay a load error. Both reach
// the one `validatePaletteName`, so the name policy itself cannot drift.
//
// [LAW:dataflow-not-control-flow] The exemption reads the SAME `isExpression`
// the eager parse and the render's fold read, so the loader cannot accept a
// shape the render declines to evaluate, nor reject one it would have settled.
const paletteOrRuleSpec: FieldSpec<string> = {
  required: false,
  // Shape-only, exactly as `paletteSpec`'s schema facet is: the allowed names
  // are resolved at load from installed palettes, and a rule is a string too.
  json: { type: "string" },
  parse: (ctx, path, field, raw) => {
    const v = optionalStringField(ctx, path, raw, field);
    return isExpression(v) ? v : validatePaletteName(ctx, path, raw);
  },
};

// [LAW:single-enforcer] Both the loader and a persist click read the same
// file value: a rule stays authored text, and a literal selection is written
// in the same order it renders and compares against a draft.
function effectFileValue(raw: unknown): FileValue<string> {
  if (typeof raw === "string") {
    if (isExpression(raw)) return { value: raw };
    const value = EFFECT_DOMAIN.global.parse(raw);
    if (value !== null) return { value };
  }
  return {
    reason: `must be ${EFFECT_DOMAIN.global.description} or a template, got ${describeValue(raw)}`,
  };
}
const effectOrRuleSpec: SelectionSpec = {
  lift: effectFileValue,
  required: false,
  json: {
    type: "string",
    description: `Use ${EFFECT_DOMAIN.global.description}, or a template choosing a selection.`,
    examples: ["wheel+shimmer"],
    anyOf: [...EFFECT_DOMAIN.global.schema, { pattern: "\\{\\{" }],
  },
  parse: (ctx, path, field, raw) => {
    const value = raw[field];
    if (value === undefined) return undefined;
    const result = effectFileValue(value);
    if ("value" in result) return result.value;
    const at = `${path}.${field}`;
    return issue(ctx, at, `${at} ${result.reason}`);
  },
};

const MENU_GLYPH = /^[^\r\n]*\S[^\r\n]*$/u;
const CLOSE_GLYPH = new RegExp(
  `^(?:${DOOR_CLOSE_GLYPH}|${DISCLOSURE_GLYPH_CLOSE})[\\uFE0E\\uFE0F]?$`,
  "u",
);

const menuGlyphSpec: FieldSpec<string> = {
  required: false,
  json: {
    type: "string",
    pattern: MENU_GLYPH.source,
    not: { pattern: CLOSE_GLYPH.source },
  },
  parse: (ctx, path, field, raw) => {
    const v = optionalStringField(ctx, path, raw, field);
    if (v === undefined || (MENU_GLYPH.test(v) && !CLOSE_GLYPH.test(v)))
      return v;
    ctx.issues.push({
      path: `${path}.${field}`,
      message: `${path}.${field}: must be one line of visible text other than a close glyph ("${DOOR_CLOSE_GLYPH}", "${DISCLOSURE_GLYPH_CLOSE}") — the settings menu needs a glyph to click`,
      line: findKeyLine(ctx.source, [...path.split("."), field]),
    });
    return undefined;
  },
};

// ─── The rows ────────────────────────────────────────────────────────────────

// [LAW:one-source-of-truth] The value a setting publishes for templates to
// read: `<setting>.effective`. A control's `unavailable` reads another setting's
// value under this name, and the settings table publishes it under the same.
export const effectiveVarOf = (name: string): string => `${name}.effective`;

const RENDERER_LABEL = `${RENDERER_GLYPH} renderer`;
// The variable the settings menu declares for why a session cannot choose a
// renderer, "" when it can (src/config/settings-menu.ts).
export const rendererUnavailableVar = (renderer: Renderer): string =>
  `${SETTINGS_NS}unavailable.${RENDERER_SETTING}.${renderer}`;

// [LAW:one-source-of-truth] The setting holding how fast a renderer's bar
// animates: the rate the session's animation clock advances against the wall
// clock (`ANIMATION_SPEEDS`), for every decorative animation — the effects,
// fades and dissolves, and a template's `frames`/`stepped` — while that
// renderer draws the session (src/dsl/render.ts).
export const speedSettingOf = <R extends Renderer>(renderer: R): `${R}Speed` =>
  `${renderer}Speed`;
// [LAW:one-type-per-behavior] One speed row per renderer, on the line under
// the renderer control. [LAW:domain-language] Each is named by the renderer's
// own label, the name the renderer list shows. [LAW:dataflow-not-control-flow] Every speed
// is drawn and can act in every session: a renderer not drawing the session
// keeps its speed for when it does, and the speed in force is the one named
// for the renderer in force.
const SPEED_FIELDS = Object.fromEntries(
  RENDERER_NAMES.map((renderer) => [
    speedSettingOf(renderer),
    enumSetting(
      ANIMATION_SPEED_NAMES,
      "1x",
      control(`${RENDERERS[renderer].label} speed`, "look", { line: 2 }),
    ),
  ]),
  // [LAW:types-are-the-program] exception: `Object.fromEntries` cannot carry a
  // mapped key type. The keys are total by construction: RENDERER_NAMES is
  // every renderer, and `speedSettingOf`'s return type pins each key's
  // spelling.
) as {
  readonly [R in Renderer as `${R}Speed`]: SessionRow<
    AnimationSpeedName,
    false
  >;
};

// Engine is a property of the selected output. A direct window always runs
// its bundle in WebKit. Terminal outputs can use either execution environment.
function engineField<T extends RendererEngine>(
  allowed: readonly T[],
  floor: NoInfer<T>,
): ConfigRow<T> {
  return { kind: "config", ...enumValues(allowed), floor };
}

// Row order is the order the settings carry everywhere they are listed — the
// menu's controls within a place, the drafts a save writes, the schema's keys.
export const GLOBAL_FIELDS = {
  // The config default for the base theme: a theme NAME, or a rule choosing
  // one per render (brandon-themes-dzl). A placement's `theme` setting other
  // than `bar` ignores it.
  palette: selection(
    "theme",
    verbatimSelection(paletteOrRuleSpec),
    { themes: "themes" },
    control("🎨 theme", "look"),
  ),
  // The config default for the PRESET — a named fragment from `presets:`
  // whose globals and root the session renders. Membership in the merged
  // `presets` map is cross-ref's. [LAW:one-source-of-truth] A preset's own
  // globals may NOT carry it: a
  // preset selecting a preset is a second, cyclic authority over which is
  // active.
  preset: selection(
    "preset",
    verbatimSelection(optionalStringSpec()),
    { from: "presets" },
    control("▦ preset", "presets", { previews: ["layout", "presetDelete"] }),
  ),
  // The config default for the STYLE (a named theme adaptation from
  // `styles:`), or a rule choosing one by data (brandon-looks-pe6).
  // Membership in the merged `styles` map is cross-ref's, which exempts a rule.
  style: selection(
    "style",
    verbatimSelection(optionalStringSpec()),
    { from: "styles" },
    control("◐ style", "gear", { previews: ["palette"] }),
    { themeDefault: true },
  ),
  // The powerline cap/separator SHAPE — one of rich-js's bundled joiners.
  endcaps: enumSetting(
    ENDCAPS_SHAPES,
    "powerline",
    control("✦ endcaps", "look"),
    {
      optionDomain: "endcaps",
    },
  ),
  // The looping EFFECT the whole bar wears (brandon-effects-2gka.d2i): `none`
  // or a selection of rich-js catalogue loops, or a rule rendering one.
  effect: selection(
    "effect",
    effectOrRuleSpec,
    { multiple: EFFECT_DOMAIN.global },
    control("✨ effect", "look"),
  ),
  // Which theme role each ROW of the closed bar wears, in order — a named
  // entry of VARIATIONS (src/themes/decor.ts): rows in `secondary`, then
  // `accent` by default (brandon-theme-picker-bgw.7g6).
  variation: enumSetting(
    VARIATION_NAMES,
    "accent",
    control("🎼 variation", "gear", {
      previews: ["layout"],
    }),
    {
      optionDomain: "variations",
      labelOf: markTrials(TRIAL_VARIATION_NAMES),
      themeDefault: true,
    },
  ),
  // Which of its role's shades each CELL of the closed bar wears — a named
  // position of the shade dial, SHADES (src/themes/decor.ts): a window of the
  // role's darkenings and lightenings, or its muted form. The default is the
  // window centred on each role's own colour — "the default will be 'middle'
  // (standard role)" (candybar-theme-colours-6fq5.e5n).
  shade: enumSetting(
    SHADE_NAMES,
    "middle",
    control("🔆 shade", "gear", {
      previews: ["layout"],
    }),
    {
      optionDomain: "shades",
      labelOf: markTrials(TRIAL_SHADE_NAMES),
      themeDefault: true,
    },
  ),
  // Whether a placement that appears mid-session fades in over 20 s
  // (brandon-effects-2gka.631) and one that leaves dissolves out over 30 s
  // (brandon-effects-2gka.3vt). Off: a bloom is a look somebody chooses.
  transitions: boolSetting(false, control("fade in/out", "look")),
  // Whether a root row that exceeds the usable width soft-wraps, between
  // cells and through a cell wider than a line (the legacy display.autoWrap).
  // False renders each row as one unbounded line, overflow off-screen.
  autoWrap: boolSetting(true, control("wrap", "config")),
  // Spaces synthesized INSIDE each segment cell per side (intra-cell, within
  // the bg fill — the legacy display.padding). Templates author content; this
  // chrome is applied structurally at the cell-formation seam. Bounded above
  // so a config value can never drive an unbounded `" ".repeat` in the daemon
  // [LAW:no-silent-failure] — the file, the click and the session pick all
  // honour PADDING_RANGE.
  padding: intSetting(
    { ...PADDING_RANGE, step: 1 },
    1,
    control("padding", "config"),
  ),
  // Seconds without a click before every open menu flashes and closes
  // (src/config/menu-timeout.ts, src/renderer/menu-idle.ts).
  menuTimeout: intSetting(
    MENU_TIMEOUT_RANGE,
    MENU_TIMEOUT_DEFAULT,
    control("menu timeout", "config"),
  ),
  // How the session's bar is drawn (RENDERERS, src/config/lanes.ts): one of
  // four ways, each listed with its long name and what it is, an option a
  // session cannot use yet listing what it needs instead of a click.
  renderer: enumSetting(
    RENDERER_NAMES,
    DEFAULT_RENDERER,
    control(RENDERER_LABEL, "look", { line: 1 }),
    {
      optionDomain: "renderers",
      labelOf: (option) => RENDERERS[option].label,
      library: {
        groups: [{ id: RENDERER_SETTING, label: RENDERER_LABEL }],
        entry: (option) => ({
          group: RENDERER_SETTING,
          description: RENDERERS[option].about,
          unavailable: rendererUnavailableVar(option),
        }),
      },
    },
  ),
  ...SPEED_FIELDS,
  nativeEngine: engineField(ENGINE_NAMES, "node"),
  juicedEngine: engineField(ENGINE_NAMES, "node"),
  tmuxEngine: engineField(ENGINE_NAMES, "node"),
  webEngine: engineField(["webkit"], "webkit"),
  // Where the WebKit window sits over the session's terminal: it acts only
  // while the session's renderer is that window.
  windowPlacement: enumSetting(
    WINDOW_PLACEMENTS,
    DEFAULT_WINDOW_PLACEMENT,
    control("window placement", "look", {
      line: 1,
      unavailable: {
        kind: "template",
        template: `{{ if ne .${effectiveVarOf(RENDERER_SETTING)} ${JSON.stringify(rendererOf("window"))} }}needs ${RENDERER_LABEL} set to ${RENDERERS[rendererOf("window")].label}{{ end }}`,
      },
    }),
  ),
  // The color depth rich-js downsamples output to (the legacy
  // display.colorCompatibility) — truecolor by default, deliberately NOT the
  // legacy "auto", which the detached daemon cannot honour (see
  // COLOR_COMPATIBILITIES). Set in the config file only: Brandon cut the
  // control (brandon-menu-ia-q30.5y4).
  colorCompatibility: {
    kind: "config",
    ...enumValues(COLOR_COMPATIBILITIES, "colorCompatibilities"),
    // Its own spec only for the migration-pointing "auto" refusal above.
    spec: colorCompatibilitySpec,
    floor: "truecolor",
  } satisfies ConfigRow<ColorCompatibility>,
  // The text segments render when their value is empty.
  default_empty_value: text(optionalStringSpec()),
  // The cell separator `plain` draws between segments. Absent means the glyph
  // rich-js's bundled `plain` joiner owns — no floor here, since naming one
  // would be a second copy of a constant that lives in rich-js.
  default_separator: text(optionalStringSpec()),
  // The settings menu's door glyph (🍫 by default, synthesized by the menu).
  menuGlyph: text(menuGlyphSpec),
} as const;

export type GlobalFieldRows = typeof GLOBAL_FIELDS;
export type GlobalField = keyof GlobalFieldRows;

// ─── Types derived from the rows ────────────────────────────────────────────

// The value a field holds, as its spec parses it.
type ValueOf<R> = R extends { readonly spec: FieldSpec<infer T> } ? T : never;

// [LAW:types-are-the-program] The `globals:` block a config authors: every
// field optional, each holding what its row's spec parses.
export type GlobalsOf<Rows> = {
  readonly [K in keyof Rows]?: ValueOf<Rows[K]>;
};

export type FieldsOfKind<Kind extends FieldRow["kind"]> = {
  [K in GlobalField]: GlobalFieldRows[K] extends { readonly kind: Kind }
    ? K
    : never;
}[GlobalField];

// The fields the one generic fold resolves: every session setting and every
// config-only value. Each is published under its own name.
export type ValuedField = FieldsOfKind<"session" | "config">;
export type SessionField = FieldsOfKind<"session">;
export type SelectionField = FieldsOfKind<"selection">;
export type ControlledField = SessionField | SelectionField;

// [LAW:types-are-the-program] What the generic fold resolves each valued field
// to — required, the field's own value type.
export type ValuedGlobals = {
  readonly [K in ValuedField]: ValueOf<GlobalFieldRows[K]>;
};

// A setting's name: a selection's session key, a session setting's field.
// Distributes over a union of fields, so a field not known until run time
// names the union of their settings.
type SettingNameOf<K extends ControlledField> = K extends ControlledField
  ? GlobalFieldRows[K] extends SelectionRow<infer S>
    ? S
    : K
  : never;
export type SettingName = {
  [K in ControlledField]: SettingNameOf<K>;
}[ControlledField];

// [LAW:one-source-of-truth] The SessionState key a controlled field's pick is
// written and read under: the one rule, for the resolution that reads a pick
// and the settings that write one.
export function settingNameOf<K extends ControlledField>(
  field: K,
): SettingNameOf<K> {
  const row: FieldRow = GLOBAL_FIELDS[field];
  return (
    row.kind === "selection" ? row.sessionKey : field
  ) as SettingNameOf<K>;
}

// [LAW:one-source-of-truth] The globals a theme may carry a default for — the
// "look" settings that decide which of the theme's own colours each cell wears
// (candybar-theme-colours-6fq5.ix8). The loader's schema, the resolution's
// rung, the save that writes an entry and the release of the picks it saves
// all range this list.
export type ThemeDefaultField = {
  [K in ControlledField]: GlobalFieldRows[K] extends {
    readonly themeDefault: true;
  }
    ? K
    : never;
}[ControlledField];

// ─── Runtime projections of the rows ────────────────────────────────────────

const ROWS = Object.entries(GLOBAL_FIELDS) as ReadonlyArray<
  [GlobalField, FieldRow]
>;

export function globalFieldRow(field: GlobalField): FieldRow {
  return GLOBAL_FIELDS[field];
}

export const VALUED_FIELDS = ROWS.filter(
  ([, row]) => row.kind === "session" || row.kind === "config",
).map(([field]) => field) as readonly ValuedField[];

export const CONTROLLED_FIELDS = ROWS.filter(
  ([, row]) => row.kind === "session" || row.kind === "selection",
).map(([field]) => field) as readonly ControlledField[];

export const THEME_DEFAULT_FIELDS = ROWS.filter(
  ([, row]) =>
    (row.kind === "session" || row.kind === "selection") && row.themeDefault,
).map(([field]) => field) as readonly ThemeDefaultField[];

// The closed lists an author's `from:` may name, each under its row's name.
export const NAMED_DOMAINS: readonly NamedDomain[] = ROWS.flatMap(([, row]) =>
  "optionDomain" in row && row.optionDomain !== undefined
    ? [row.optionDomain]
    : [],
);

// The row of a valued field, typed to its value.
export function valuedRow<K extends ValuedField>(
  field: K,
): Valued<ValuedGlobals[K]> & { readonly kind: "session" | "config" } {
  return GLOBAL_FIELDS[field] as unknown as Valued<ValuedGlobals[K]> & {
    readonly kind: "session" | "config";
  };
}

// The floor of a valued field: what renders when nothing above it decides.
export const floorOf = <K extends ValuedField>(field: K): ValuedGlobals[K] =>
  valuedRow(field).floor;

// The primitive a field's value is written as — the one fact a persist
// write's JSON5 text, a payload input's declared type and its default read.
export type WireKind = "string" | "number" | "boolean";
export function wireKindOf(field: GlobalField): WireKind {
  const row: FieldRow = GLOBAL_FIELDS[field];
  if (row.kind === "text") return "string";
  const { domain } = row;
  return domain === "bool"
    ? "boolean"
    : typeof domain === "object" && "min" in domain
      ? "number"
      : "string";
}

// The named option domain a field's row draws its values from (`styles`,
// `presets`), for a key that is a field at all; null when its row names none.
export function optionDomainOf(key: string): string | null {
  if (!Object.hasOwn(GLOBAL_FIELDS, key)) return null;
  const row: FieldRow = GLOBAL_FIELDS[key as GlobalField];
  if (row.kind === "text") return null;
  const { domain } = row;
  return typeof domain === "object" &&
    "from" in domain &&
    typeof domain.from === "string"
    ? domain.from
    : null;
}

// [LAW:one-source-of-truth] The boolean-ish inputs a boolean field's file
// value is written from — a `persist` action's gate is an ALLOW-LIST whose
// members pass through verbatim, so a config author writing
// `cycle: ["true", "false"]` or `to: "0"` reaches the file with the raw member
// string, not a pre-canonicalized "1"/"".
const BOOLEAN_TRUTHY = new Set(["1", "true"]);
const BOOLEAN_FALSY = new Set(["0", "false", ""]);

// [LAW:parse-dont-validate] The typed value a field's file holds, from the
// string a write carries — or the reason there is none, which a click throws
// and the loader reports. The one lift from the wire's string into the file's
// primitive, read by what writes the file and by what judges what it would
// write.
export type FileValue<T = string | number | boolean> =
  | { readonly value: T }
  | { readonly reason: string };

export function liftToFile(field: GlobalField, raw: string): FileValue {
  const row = GLOBAL_FIELDS[field];
  if (row.kind === "selection") return row.spec.lift(raw);
  const kind = wireKindOf(field);
  if (kind === "string") return { value: raw };
  if (kind === "number") {
    // Every number field is an integer range, and the file holds the integer
    // as written: a spelling that parses to another (`0x10`, `1e1`, `3.0`)
    // would write a number its author never wrote.
    const n = Number(raw);
    return Number.isInteger(n) && String(n) === raw
      ? { value: n }
      : { reason: `expects an integer written plainly, got "${raw}"` };
  }
  if (BOOLEAN_TRUTHY.has(raw)) return { value: true };
  if (BOOLEAN_FALSY.has(raw)) return { value: false };
  return {
    reason: `expects boolean-ish (1, 0, true, false), got "${raw}"`,
  };
}

// The domain a control changing `field` from the bar ranges, as its row
// declares it beside the field's spec — `text` for a field no control shape
// fits.
export function globalsControlDomain(
  field: GlobalField,
): ControlDomain | "text" {
  const row = GLOBAL_FIELDS[field];
  return row.kind === "text" ? "text" : rangedDomain(row);
}

// The domain of a setting the bar controls. Every controlled row declares
// one, so this cannot be asked of a field no control shape fits.
export function settingControlDomain(field: ControlledField): ControlDomain {
  return rangedDomain(GLOBAL_FIELDS[field]);
}

// [LAW:one-source-of-truth] A row with a named domain is ranged by that name,
// so the picker and the click gate resolve the one registration that carries
// its facets; every other row by the members it declares.
function rangedDomain(
  row: Exclude<FieldRow, { readonly kind: "text" }>,
): ControlDomain {
  return "optionDomain" in row && row.optionDomain !== undefined
    ? { from: row.optionDomain.name }
    : row.domain;
}
