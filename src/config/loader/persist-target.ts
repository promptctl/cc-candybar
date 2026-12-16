// [LAW:one-source-of-truth] THE parser for what a `persist`/`reset` action's
// key STRING may legally name — the single place a key is classified as a
// Globals field, a segment's palette (its placements' theme default), or a
// preset's layout root, so cross-ref validation (load time), the config-file store (write/delete),
// and the daemon's write-gate all classify a key through ONE authority
// instead of three independently-drifting checks.
//
// [LAW:types-are-the-program] A discriminated union, not a bag of optional
// fields: every legal key shape is representable, every illegal one
// collapses to `null` at exactly this one boundary — no downstream consumer
// re-parses the string itself.
//
// [LAW:one-source-of-truth] Every target is ALSO a path into the config file
// (candybar-config-dqe): the file is the one durable store, so a persist key
// is nothing more than the spelling of where in that file the value lives.
// `persistPath` is that projection, stated once; the writer splices at it,
// `reset` deletes it, and "is this preset customized" asks whether the file
// authors it.

import type { Globals } from "../dsl-types.js";
import type { Tagged } from "../../utils/plain.js";
import type { Path } from "../json5-edit.js";
import type { FieldDomain, RangeDomain } from "../setting-control.js";
import { SESSION_KEY_TO_SETTING, SETTINGS } from "../setting-projections.js";
import {
  globalsControlDomain,
  liftToFile,
  THEME_DEFAULT_FIELDS,
  type FileValue,
  type ThemeDefaultField,
} from "../globals-fields.js";
import {
  GLOBALS_SCHEMA,
  isGlobalsField,
  isPresetGlobalsField,
  PRESET_GLOBALS_SCHEMA,
  THEME_DEFAULT_SCHEMA,
} from "./globals.js";
import { SEGMENT_DELTA_SCHEMA } from "./segments.js";
import {
  record,
  type RecordSchema,
  type ValidateCtx,
} from "./validate-core.js";

export interface PersistTargetArms {
  readonly globals: { readonly field: keyof Globals };
  readonly "segment-palette": { readonly segment: string };
  // One preset's own globals fragment — the layer that wins over `globals`
  // for every field it names while that preset is active (presetGlobals,
  // src/config/presets.ts), so a value meant to hold under the preset lands
  // here or is shadowed.
  readonly "preset-globals": {
    readonly preset: string;
    readonly field: keyof Globals;
  };
  // One theme's default look (src/config/theme-defaults.ts) — the rung under
  // the config's globals, so a reset that returns a look field to the bundled
  // default clears it too.
  readonly "theme-default": {
    readonly theme: string;
    readonly field: ThemeDefaultField;
  };
  // The layout one preset renders. A structural edit (remove/insert a
  // segment) lands in the ROW of the cascade that holds the segment —
  // `presets.<name>.root` or the config's own `root`, the file's or the
  // bundled default's — resolved by the config-file store per click.
  readonly "preset-root": { readonly preset: string };
}
export type PersistTarget = Tagged<"scope", PersistTargetArms>;

// [LAW:locality-or-seam] `segments.<name>.palette` reuses the SAME dotted
// namespacing SegmentDecl.vars already uses for segment-local variables
// (`<segment>.<var>`, declared in src/dsl/render.ts) — one idiom for "a name
// scoped under a segment", not a bespoke second syntax invented for persist
// targets alone. `presets.<name>.root` mirrors it one level up and IS the
// config-file path of the tree it edits — presetRoot()'s reported path
// (src/config/presets.ts) spells the same string, so a diagnostic and a
// write name one location.
const SEGMENT_PALETTE_KEY = /^segments\.([^.]+)\.palette$/;
// [LAW:one-source-of-truth] GREEDY capture, not `[^.]+` — a preset name is
// validated only non-empty/slash/newline-free (loader/presets.ts), so a dot
// is a legal preset name (e.g. "v1.compact"). presetRootKey always appends
// the literal ".root" suffix, so a greedy `(.+)` backtracks to the RIGHTMOST
// occurrence of that anchored suffix and correctly recovers the full name
// for ANY preset name, dotted or not — round-tripping presetRootKey exactly.
const PRESET_ROOT_KEY = /^presets\.(.+)\.root$/;
// The same greedy name and anchored suffix; the field is one a preset fragment
// may author (never a dotted name).
const PRESET_GLOBALS_KEY = /^presets\.(.+)\.globals\.([^.]+)$/;
// The same greedy name and anchored suffix: a theme name is whatever rich-js
// installs, so it round-trips themeDefaultKey dotted or not; the field is one
// of THEME_DEFAULT_FIELDS (never dotted).
const THEME_DEFAULT_KEY = /^themeDefaults\.(.+)\.([^.]+)$/;

// [LAW:one-source-of-truth] THE builder for a preset's root key — the
// inverse of PRESET_ROOT_KEY's parse. edit-chrome.ts's synthesis and
// config-validators.ts's always-registered contribution both import it, so
// the two write-side spellings cannot drift from the read-side regex.
export function presetRootKey(name: string): string {
  return `presets.${name}.root`;
}

// THE builder for a theme-default key — the inverse of THEME_DEFAULT_KEY.
export function themeDefaultKey(
  theme: string,
  field: ThemeDefaultField,
): string {
  return `themeDefaults.${theme}.${field}`;
}

export const isThemeDefaultField = (key: string): key is ThemeDefaultField =>
  (THEME_DEFAULT_FIELDS as readonly string[]).includes(key);

// THE builder for a preset-globals key — the inverse of PRESET_GLOBALS_KEY.
export function presetGlobalsKey(name: string, field: keyof Globals): string {
  return `presets.${name}.globals.${field}`;
}

export function parsePersistTarget(key: string): PersistTarget | null {
  if (isGlobalsField(key)) return { scope: "globals", field: key };
  const segmentMatch = SEGMENT_PALETTE_KEY.exec(key);
  if (segmentMatch)
    return { scope: "segment-palette", segment: segmentMatch[1]! };
  const globalsMatch = PRESET_GLOBALS_KEY.exec(key);
  if (globalsMatch && isPresetGlobalsField(globalsMatch[2]!)) {
    return {
      scope: "preset-globals",
      preset: globalsMatch[1]!,
      field: globalsMatch[2],
    };
  }
  const themeMatch = THEME_DEFAULT_KEY.exec(key);
  if (themeMatch && isThemeDefaultField(themeMatch[2]!)) {
    return {
      scope: "theme-default",
      theme: themeMatch[1]!,
      field: themeMatch[2],
    };
  }
  const presetMatch = PRESET_ROOT_KEY.exec(key);
  return presetMatch ? { scope: "preset-root", preset: presetMatch[1]! } : null;
}

// [LAW:types-are-the-program] A config-file path as its steps — the shape
// json5-edit's setValue/deleteValue/nodeAt navigate by — so a dotted preset
// name is one step, never re-split on "." downstream.
export type ConfigPath = Path;

// A target that writes a value into the config file, as against a tree op.
export type ValueTarget = Exclude<PersistTarget, { scope: "preset-root" }>;

export function persistPath(target: ValueTarget): ConfigPath {
  switch (target.scope) {
    case "globals":
      return ["globals", target.field];
    case "preset-globals":
      return ["presets", target.preset, "globals", target.field];
    case "segment-palette":
      return ["segments", target.segment, "palette"];
    case "theme-default":
      return ["themeDefaults", target.theme, target.field];
  }
}

// [LAW:one-source-of-truth] The schema that reads the record a target's value
// lands in — the one the loader judges that place by, so a rule is a member
// only where that schema takes one.
const PLACE_SCHEMAS: Readonly<
  Record<ValueTarget["scope"], RecordSchema<object>>
> = {
  globals: GLOBALS_SCHEMA,
  "preset-globals": PRESET_GLOBALS_SCHEMA,
  "theme-default": THEME_DEFAULT_SCHEMA,
  "segment-palette": SEGMENT_DELTA_SCHEMA,
};

// [LAW:parse-dont-validate] The typed value the file holds at a target, from the
// string a write carries — or the reason there is none, which a click throws
// and the loader reports.
export function persistedValueOf(target: ValueTarget, raw: string): FileValue {
  return target.scope === "segment-palette"
    ? { value: raw }
    : liftToFile(target.field, raw);
}

type Spelling = (value: string) => string;

const asWritten: Spelling = (value) => value;

// [LAW:types-are-the-program] How each kind of domain spells a value. One arm
// per kind, so a new kind fails to compile here until it says how its values
// are spelled.
function spellingIn(domain: FieldDomain): Spelling {
  switch (domain.kind) {
    case "multiple":
      return (raw) => domain.multiple.parse(raw) ?? raw;
    case "bool":
    case "range":
    case "from":
    case "themes":
    case "text":
      return asWritten;
  }
}

// [LAW:one-source-of-truth] A set-valued setting owns the same spelling for a
// declared choice, a template-bound member and the value in its file. An
// unparsed value reaches the normal validator with the author's spelling, and
// so does every value of a key no globals field holds.
export function actionValueSpelling(
  write: "set" | "persist",
  key: string,
): Spelling {
  const session = write === "set" ? SESSION_KEY_TO_SETTING.get(key) : undefined;
  const target = write === "persist" ? parsePersistTarget(key) : undefined;
  const field =
    session !== undefined
      ? SETTINGS[session].configKey
      : target && "field" in target
        ? target.field
        : undefined;
  return field === undefined
    ? asWritten
    : spellingIn(globalsControlDomain(field));
}

// [LAW:single-enforcer] The range a stepper at a target steps in: that of the
// globals field its value lands in, where the field holds an integer. Null at
// every other target, where the load refuses a stepper and a click throws.
// One arm per scope, so a new one fails to compile here until it says.
export function steppedRange(target: PersistTarget): RangeDomain | null {
  switch (target.scope) {
    case "globals":
    case "preset-globals":
    case "theme-default": {
      const domain = globalsControlDomain(target.field);
      return domain.kind === "range" ? domain : null;
    }
    case "segment-palette":
    case "preset-root":
      return null;
  }
}

// [LAW:single-enforcer] The loader's own verdict on the value a click would
// write at a target: `null` when the file would hold it, else the message the
// loader would refuse the file with. What the merged config alone decides (a
// declared style or preset) is cross-ref's.
export function persistedValueIssue(
  ctx: ValidateCtx,
  target: ValueTarget,
  raw: string,
): string | null {
  const lifted = persistedValueOf(target, raw);
  if ("reason" in lifted) return lifted.reason;
  const steps = persistPath(target);
  const scratch: ValidateCtx = {
    ...ctx,
    source: "",
    issues: [],
    groups: [],
    unplaced: [],
    inherited: [],
  };
  record(scratch, PLACE_SCHEMAS[target.scope], steps.slice(0, -1).join("."), {
    [steps[steps.length - 1]!]: lifted.value,
  });
  return scratch.issues[0]?.message ?? null;
}
