// [LAW:one-source-of-truth] brandon-save-undo-bwi.hpi — the session's UNSAVED
// settings. Every settings control writes the session; a setting is a DRAFT
// exactly while the bar the session renders differs from the bar the config
// file renders on its own. That is derived here, never stored: there is no
// dirty flag to fall out of step with the file, so a save — or a hand edit —
// that makes the file agree with the session clears the draft the same instant
// it clears the difference, and a pick the render ignores (a preset or style
// the config no longer declares) is never one.
//
// One function, two readers: the render publishes the count (the `💾 save`
// cell exists while it is non-zero) and the `save` verb writes exactly the
// list it returns, computed at click time over the same session and config,
// so the button's count and the click's write cannot describe different sets.

import type { SessionStateReader } from "../renderer-interface/session-state.js";
import type { SessionId } from "../daemon/foundations/session-id.js";
import {
  addressScope,
  isPlacementSettingKey,
  type PlacementAddress,
} from "../config/placement-identity.js";
import type { LayerRole } from "../config/layer-role.js";
import { isFixedPlacement } from "../config/door.js";
import type { WholeBar } from "../config/view-level.js";
import {
  rangeOf,
  settingOrderProblems,
  settingSpelling,
  type DslConfig,
  type Globals,
  type RawDslConfig,
  type SettingValue,
} from "../config/dsl-types.js";
import {
  placementFold,
  settingTable,
  type PlacementRow,
} from "../config/setting-table.js";
import {
  THEME_DEFAULT_FIELDS,
  type ThemeDefaultField,
} from "../config/globals-fields.js";
import { isPresetGlobalsField } from "../config/loader/globals.js";
import {
  parsePersistTarget,
  persistPath,
  presetGlobalsKey,
  isThemeDefaultField,
  themeDefaultKey,
  type ConfigPath,
} from "../config/loader/persist-target.js";
import { presetByName, presetGlobals, presetNames } from "../config/presets.js";
import { BUNDLED_PRESETS } from "./bundled-presets.js";
import {
  SETTINGS,
  SETTING_PROJECTIONS,
  perSetting,
  type ConfigOnlyField,
  type SettingName,
  type SettingProjection,
} from "../config/setting-projections.js";
import {
  BOOLEAN_FALSE,
  BOOLEAN_TRUE,
  listResolvablePaletteNames,
  type Selection,
} from "../themes/policy.js";
import { type SettingCounts } from "./render-payload.js";
import {
  presetOf,
  resolveEffectiveGlobals,
  type EffectiveGlobals,
} from "../config/effective-globals.js";

export interface SettingDraft extends SettingProjection {
  // What the session renders the setting as — the value a save writes.
  readonly value: string;
  // The persist key the value lands at: the layer that wins for this field
  // under the preset being saved.
  readonly target: string;
}

// [LAW:one-source-of-truth] A setting's resolved value in the spelling its
// SessionState key uses — the spelling a pick writes, decided by the value's
// own primitive, so a setting declared in its row compares with no edit here.
// A theme or style chosen by RULE has no name until a render evaluates it, so
// it is `null`: it equals only the same rule, and saving a picked name
// replaces the rule with it.
function spelled(
  e: EffectiveGlobals,
  name: SettingName | ConfigOnlyField,
): string | null {
  const value: string | number | boolean | Selection<unknown> = e[name];
  switch (typeof value) {
    case "boolean":
      return value ? BOOLEAN_TRUE : BOOLEAN_FALSE;
    case "number":
      return String(value);
    case "string":
      return value;
    default:
      return value.kind === "decided" ? value.name : null;
  }
}

const SETTING_ROWS = Object.entries(SETTINGS) as ReadonlyArray<
  [keyof typeof SETTINGS, SettingProjection]
>;

const NOT_CUSTOMIZED = (): boolean => false;

// The bar the session renders: its own picks over the config.
function sessionGlobals(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
): EffectiveGlobals {
  return resolveEffectiveGlobals(config, sessionPick, NOT_CUSTOMIZED);
}

// [LAW:one-source-of-truth] The settings other settings resolve THROUGH, in
// the order the resolution reads them: the preset chooses the globals every
// later field reads, and the theme chooses the theme default the look falls
// back to (src/config/theme-defaults.ts). A setting is measured against the
// file under the session's picks of every selector resolved BEFORE it — what
// a fresh session would draw once those picks were saved too — so picking a
// theme does not turn that theme's own default look into drafts, and a pick
// equal to it is none. A selector is measured without its own pick, or it
// could never differ.
const SELECTORS: readonly SettingName[] = ["preset", "theme"];

// The file's bar under the session's picks of the first `depth` selectors.
function fileThrough(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
  depth: number,
): EffectiveGlobals {
  const held = new Set<string>(
    SELECTORS.slice(0, depth).map((name) => SETTINGS[name].sessionKey),
  );
  return resolveEffectiveGlobals(
    config,
    (key) => (held.has(key) ? sessionPick(key) : null),
    NOT_CUSTOMIZED,
  );
}

// [LAW:dataflow-not-control-flow] Each setting's base, as one lookup: the
// selectors' own depth, every other setting under all of them.
function baseOf(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
): (name: SettingName) => EffectiveGlobals {
  const bases = Array.from({ length: SELECTORS.length + 1 }, (_, depth) =>
    fileThrough(config, sessionPick, depth),
  );
  return (name) => {
    const depth = SELECTORS.indexOf(name);
    return bases[depth === -1 ? SELECTORS.length : depth]!;
  };
}

// [LAW:one-source-of-truth] THE comparison a draft and a saved preset are both
// made of: each of `rows` whose value the session renders differs from the
// value `baseOf` it resolves to, and names a value at all (a theme or style
// chosen by rule has none to write). `targetOf` says where each would land.
function differing(
  rows: ReadonlyArray<[SettingName, SettingProjection]>,
  session: EffectiveGlobals,
  baseOf: (name: SettingName) => EffectiveGlobals,
  targetOf: (row: SettingProjection) => string,
): readonly SettingDraft[] {
  return rows.flatMap(([name, row]) => {
    const value = spelled(session, name);
    return value === null || value === spelled(baseOf(name), name)
      ? []
      : [{ ...row, value, target: targetOf(row) }];
  });
}

// [LAW:one-source-of-truth] The value the session's own layer resolves a
// setting to, in its SessionState spelling — the layer a step click writes, so
// the value it steps from while the session holds no pick. It is the same
// resolution a draft is measured against: under a preset that pins the field
// it is the preset's value, never top-level globals the preset shadows. A
// placement inherits this same value. A config-only field no session picks
// resolves through the layers alone.
export function sessionSettingValue(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
  name: SettingName | ConfigOnlyField,
): string | null {
  return spelled(sessionGlobals(config, sessionPick), name);
}

// One linear snapshot of the visible bar for a presentation consumer.
export function visibleSettings(
  config: DslConfig,
  pick: (key: string) => string | null,
) {
  const globals = sessionGlobals(config, pick);
  const { blocked } = placementOrder(config, globals.preset, pick);
  const values = new Map<string, string | null>();
  for (const [name, row] of SETTING_ROWS)
    values.set(row.sessionKey, spelled(globals, name));
  for (const row of slotsOf(config, globals.preset))
    values.set(
      row.key,
      settingSpelling(
        placementFold(row, blocked.has(row.key) ? null : pick(row.key)).value,
      ),
    );
  return values;
}

// Every setting the session renders differently from `config`, the bar its
// picks are drawn over: the whole bar, or the bar at the level a save writes.
// The
// preset is the layer every other field resolves through, so the preset
// compares against the file alone and every other field against the file
// under the preset the save lands — the bar a fresh session opens on after
// it — and lands in that preset's own globals when its fragment names the
// field, where a top-level value would be shadowed.
export function settingDrafts(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
): readonly SettingDraft[] {
  const session = sessionGlobals(config, sessionPick);
  return differing(SETTING_ROWS, session, baseOf(config, sessionPick), (row) =>
    landingKey(config, session.preset, row.configKey),
  );
}

// [LAW:one-source-of-truth] THE layer a written globals field lands at under
// `preset`: that preset's own globals when its fragment names the field — a
// top-level value there is shadowed, so the click would land and the bar never
// change — else top-level globals.
function landingKey(
  config: DslConfig,
  preset: string,
  field: keyof Globals,
): string {
  return field in (presetByName(config.presets, preset).globals ?? {})
    ? presetGlobalsKey(preset, field)
    : field;
}

// Where a durable click on `key` lands in a file for this session. A globals
// field lands in the layer that wins under the preset the whole bar renders,
// since the file is read by the whole bar whatever level a view draws; every
// other persist key names its own place. A save lands by the bar it was drawn
// on instead, because it promises that bar holds its picks.
export function durableLanding(
  whole: WholeBar,
  sessionPick: (key: string) => string | null,
  key: string,
): string {
  const target = parsePersistTarget(key);
  return target?.scope === "globals"
    ? landingKey(whole, presetOf(whole, sessionPick).value, target.field)
    : key;
}

// [LAW:one-source-of-truth] The globals `config` renders under the preset
// the session renders there, as the render resolves it: what a stepper steps
// from while the layer it writes leaves its field unset.
export function renderedGlobals(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
): Globals {
  return presetGlobals(config, presetOf(config, sessionPick).value);
}

// ─── A placement's settings (brandon-segment-settings-i4n.g64) ─────────────

// One placement setting the session renders differently from the levels: the
// value configure mode's control wrote, the address a save files it under,
// and where the bar it was judged on places it — the layout `preset`
// renders, from the node the level `arrangedAt` arranged, which a save to
// that level writes in place.
export interface PlacementDraft extends PlacementAddress {
  readonly setting: string;
  // The session key the value is held at — what a save releases.
  readonly key: string;
  readonly value: SettingValue;
  // Every preset whose layout places the address with another value, and the
  // level that arranged the node it places it on.
  readonly places: readonly PlacementPlace[];
}

export interface PlacementPlace {
  readonly preset: string;
  readonly arrangedAt: LayerRole | null;
}

// Every placement setting the session renders differently from the value the
// levels give that placement, in one preset's layout. A stale pick is no
// draft: the fold draws the levels' value for it.
export function placementDraftsIn(
  config: DslConfig,
  preset: string,
  sessionPick: (key: string) => string | null,
): readonly PlacementDraft[] {
  return slotsOf(config, preset).flatMap((row) => {
    const { value } = placementFold(row, sessionPick(row.key));
    return settingSpelling(value) === settingSpelling(row.beneath)
      ? []
      : [
          {
            id: row.id,
            segment: row.segment,
            setting: row.setting,
            key: row.key,
            value,
            places: [{ preset, arrangedAt: row.arrangedAt }],
          },
        ];
  });
}

// [LAW:one-source-of-truth] A pick is held by address, so it is one draft per
// address: one value, at every preset whose levels give that placement another
// value. A save decides once, from all of them, where the value lands, so no
// preset the session can switch to draws something else once the pick is
// released. A pick for an address no preset places is no draft and is kept
// (see the save's release).
export function placementDrafts(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
): readonly PlacementDraft[] {
  const byKey = new Map<string, PlacementDraft>();
  for (const preset of presetNames(config.presets))
    for (const draft of placementDraftsIn(config, preset, sessionPick)) {
      const held = byKey.get(draft.key);
      byKey.set(
        draft.key,
        held === undefined
          ? draft
          : { ...held, places: [...held.places, ...draft.places] },
      );
    }
  return [...byKey.values()];
}

// [LAW:single-enforcer] What unsaved picks about to land would break between
// a placement's settings (`settingOrderProblems`, the relation the loader
// holds the file to): each placement a write touches, in whichever preset's
// layout holds it, resolved as the written value over the session's pick over
// the file's value. A write to a key no slot holds touches no placement.
export function placementPickProblems(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
  writes: ReadonlyArray<{
    readonly key: string;
    readonly value: string | null;
  }>,
): readonly string[] {
  const written = new Map(writes.map((w) => [w.key, w.value]));
  const read = (k: string): string | null =>
    written.has(k) ? written.get(k)! : sessionPick(k);
  return placementOrder(config, presetOf(config, read).value, read, written)
    .problems;
}

// The ranged settings of each placement one preset's layout holds, grouped
// by address, where one of them must stay at least another.
function orderedGroups(
  config: DslConfig,
  preset: string,
): ReadonlyArray<readonly PlacementRow[]> {
  const ranges = new Map<string, PlacementRow[]>();
  for (const row of slotsOf(config, preset).filter((r) => rangeOf(r.decl)))
    ranges.set(addressScope(row), [
      ...(ranges.get(addressScope(row)) ?? []),
      row,
    ]);
  return [...ranges.values()].filter((group) =>
    group.some((r) => rangeOf(r.decl)?.atLeast),
  );
}

function placementOrder(
  config: DslConfig,
  preset: string,
  pick: (key: string) => string | null,
  touched?: ReadonlyMap<string, unknown>,
) {
  const problems: string[] = [];
  const blocked = new Set<string>();
  for (const group of orderedGroups(config, preset)) {
    if (touched && !group.some((r) => touched.has(r.key))) continue;
    const values = Object.fromEntries(
      group.map((r) => [r.setting, placementFold(r, pick(r.key)).value]),
    );
    const decls = Object.fromEntries(group.map((r) => [r.setting, r.decl]));
    const invalid = settingOrderProblems(decls, values);
    if (!invalid.length) continue;
    problems.push(
      ...invalid.map(
        ({ message }) => `placement "${group[0]!.id}": ${message}`,
      ),
    );
    // Revert the related ranges together to the loader-proved file values.
    for (const r of group) blocked.add(r.key);
  }
  return { problems, blocked };
}

// The order problems of the picks in the layout the session renders.
const orderOf = (config: DslConfig, pick: (key: string) => string | null) =>
  placementOrder(config, presetOf(config, pick).value, pick);

// A hand edit or a config reload can invalidate picks previously admitted
// together. Keep the raw values editable and expose legal values to the draw.
export function placementReader(config: DslConfig, raw: SessionStateReader) {
  let held:
    | {
        sid: SessionId;
        revision: number;
        order: ReturnType<typeof placementOrder>;
      }
    | undefined;
  const order = (sid: SessionId) => {
    const revision = raw.revision(sid);
    if (!held || held.sid !== sid || held.revision !== revision)
      held = {
        sid,
        revision,
        order: orderOf(config, (key) => raw.get(sid, key)),
      };
    return held.order;
  };
  return {
    revision: (sid: SessionId) => raw.revision(sid),
    get: (sid: SessionId, key: string) =>
      isPlacementSettingKey(key) && order(sid).blocked.has(key)
        ? null
        : raw.get(sid, key),
    problems: (sid: SessionId) => order(sid).problems,
  };
}

// The placement settings of one preset's layout (src/config/setting-table.ts).
function slotsOf(config: DslConfig, preset: string): readonly PlacementRow[] {
  return [...settingTable(config).placementsIn(preset).values()];
}

// Save as preset (brandon-save-undo-bwi.o6u): the bar the session renders, as
// a new preset — a copy of the preset it is in (`from`: its arrangement and
// its globals, rules included, which the writer copies) with every display
// setting the session picked differently laid over it. Drafts are included:
// the session's picks are what it renders. The name is the writer's to
// choose, from the file it writes.
export interface PresetSnapshot {
  readonly from: string;
  readonly globals: Globals;
  readonly picks: readonly SettingDraft[];
  readonly placements: readonly PlacementDraft[];
}

export function presetSnapshot(
  config: WholeBar,
  sessionPick: (key: string) => string | null,
): PresetSnapshot {
  const session = sessionGlobals(config, sessionPick);
  const preset = presetByName(config.presets, session.preset);
  const globals = preset.globals ?? {};
  // A preset cannot select another preset. Its schema excludes that row.
  const picks = differing(
    SETTING_ROWS.filter(([name]) => name !== "preset"),
    session,
    baseOf(config, sessionPick),
    (row) => row.configKey,
  );
  const palette =
    session.theme.kind === "decided"
      ? session.theme.name
      : session.theme.source;
  return {
    from: session.preset,
    // The writer applies explicit picks over these globals. Capture an
    // inherited palette here, including the source of a theme rule.
    globals: picks.some((pick) => pick.configKey === "palette")
      ? globals
      : { ...globals, palette },
    picks,
    // The copy is of the preset the session is in. The bar's own cells are
    // in no row a copy could own: their drafts stay the session's, by
    // address, for a save to write.
    // [LAW:one-source-of-truth] Which cells are the bar's own is the one
    // list in the door.
    placements: placementDraftsIn(config, session.preset, sessionPick).filter(
      (draft) => !isFixedPlacement(draft.id),
    ),
  };
}

// ─── A theme's default look (candybar-theme-colours-6fq5.ix8) ──────────────

// [LAW:types-are-the-program] What `⤓ default for <theme>` would save: the
// active theme's name and the look its rung would hold, every field a NAME —
// or nothing, because a rule chose the theme (a `globals.palette` holding a
// template has no answer until a render evaluates it, and a theme's default
// is keyed by name). A style rule cannot reach the look: it lives in the
// config's globals, which outrank the rung, so that field is the rung's own.
export type ThemeDefaultSave =
  | { readonly kind: "rule" }
  | {
      readonly kind: "look";
      readonly theme: string;
      readonly look: Readonly<Record<ThemeDefaultField, string>>;
      // Whether the look differs from what the theme's default already
      // resolves to — a save would change the file.
      readonly differs: boolean;
    };

// The look a config declaring nothing but `theme` would draw: the theme's
// own default over the floors — the bar every session opens on once the look
// is that theme's default and nothing above the rung says otherwise.
function themeOwnLook(config: DslConfig, theme: string): EffectiveGlobals {
  return resolveEffectiveGlobals(
    { ...config, globals: { palette: theme }, presets: {} },
    () => null,
    NOT_CUSTOMIZED,
  );
}

// [LAW:one-source-of-truth] One reading, two readers: the render publishes
// `theme` and `differs` (the control names the theme a click would write, and
// shows exactly while a save would change something) and the verb writes
// `look`, both over the same session and config, so the control and its click
// cannot describe different looks.
//
// The look is what the theme's rung can show: a field the config's globals
// declare — the file's own, or the active preset's — outranks the rung
// (src/config/theme-defaults.ts), so whatever the session draws there is not
// the theme's to keep, and the entry keeps the theme's own value. Without
// that, a preset's pin (the bundled `zen` preset's `style: "dim"`) would leak
// into a default every preset wears, and a file's `globals.shade` would offer
// a save on every theme that could never take effect.
export function themeDefaultSave(
  config: WholeBar,
  sessionPick: (key: string) => string | null,
): ThemeDefaultSave {
  const session = sessionGlobals(config, sessionPick);
  const theme = spelled(session, "theme");
  if (theme === null) return { kind: "rule" };
  const own = themeOwnLook(config, theme);
  const declared = presetGlobals(config, session.preset);
  const look = Object.fromEntries(
    THEME_DEFAULT_FIELDS.map((f) => [
      f,
      spelled(declared[f] === undefined ? session : own, f),
    ]),
  ) as Record<ThemeDefaultField, string>;
  return {
    kind: "look",
    theme,
    look,
    differs: THEME_DEFAULT_FIELDS.some((f) => look[f] !== spelled(own, f)),
  };
}

// [LAW:one-source-of-truth] What a `reset` of one config key clears: every
// layer between the bundled default and the bar. A setting lives in up to four
// places: the session's pick, the file's top-level `globals.<field>`, a
// preset's own fragment (`presets.<p>.globals.<field>`, where a save lands when
// that preset names the field), and — for a look field — each theme's default
// (`themeDefaults.<theme>.<field>`, where `⤓ default for <theme>` lands). Reset
// clears all of them, so the bar returns to the bundled default under whichever
// bundled preset and theme are showing. A fragment is
// cleared only for a preset the BUNDLED default declares: there the file's
// entry is a delta over the bundled one, while a preset the user authored is
// the user's own content, its pin included — even one a save overwrote, since
// the bundled default has no value for a preset it does not declare, and
// deleting the pin would rewrite (or, as the last field, prune away) the
// preset itself. Any other key — a segment's palette pin, a preset root — is
// one path in the file and no session key.
export interface ResetLayers {
  readonly sessionKeys: readonly string[];
  readonly fileKeys: readonly string[];
}

export function resetLayers(key: string): ResetLayers {
  const settings = SETTING_PROJECTIONS.filter((p) => p.configKey === key);
  return {
    sessionKeys: settings.map((p) => p.sessionKey),
    fileKeys: [
      key,
      ...(isPresetGlobalsField(key)
        ? BUNDLED_PRESETS.map((preset) => presetGlobalsKey(preset, key))
        : []),
      ...(isThemeDefaultField(key)
        ? listResolvablePaletteNames().map((theme) =>
            themeDefaultKey(theme, key),
          )
        : []),
    ],
  };
}

// The config keys whose reset would change the config FILE: some layer
// `resetLayers` names holds a value in the file as written. Read off the raw
// parse, because the merged config cannot tell a file's value from the
// bundled default's.
export function fileHeldSettings(raw: RawDslConfig): ReadonlySet<string> {
  return new Set(
    SETTING_PROJECTIONS.map((p) => p.configKey).filter((key) =>
      resetLayers(key).fileKeys.some((fileKey) =>
        holds(raw, filePath(fileKey)),
      ),
    ),
  );
}

// [LAW:one-source-of-truth] The session key of every pick that differs from
// the bar `config`, settings and placements alike: against the bar a session
// draws, what the save cell counts, a save from it writes and its promise
// leaves; against the whole bar, what an edit has to keep.
export function draftKeys(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
): readonly string[] {
  return [
    ...settingDrafts(config, sessionPick).map((d) => d.sessionKey),
    ...placementDrafts(config, sessionPick).map((p) => p.key),
  ];
}

// [LAW:one-source-of-truth] What the menu's save cell counts and its controls
// mark: every draft a save at the level `drawn` is cut at writes, settings and
// placements alike, so the cell counts what its confirm writes whichever
// level the view holds; and, per setting, whether its reset would change
// anything — the session holds a draft for it against the whole bar or the
// file holds a value for it (`fileHeld`, from fileHeldSettings over the
// file's raw parse), exactly the layers the reset clears
// (brandon-menu-ia-q30.nk8). A value the active preset pins is neither, so it
// is not marked: a reset could not move it.
export function settingCounts(
  config: WholeBar,
  drawn: DslConfig,
  fileHeld: ReadonlySet<string>,
  sessionPick: (key: string) => string | null,
): SettingCounts {
  const drafts = settingDrafts(config, sessionPick);
  const drafted = new Set(drafts.map((d) => d.configKey));
  const resettable = perSetting(
    (name) =>
      drafted.has(SETTINGS[name].configKey) ||
      fileHeld.has(SETTINGS[name].configKey),
  );
  const themeDefault = themeDefaultSave(config, sessionPick);
  return {
    unsaved: draftKeys(drawn, sessionPick).length,
    resettable,
    themeDefault:
      themeDefault.kind === "look" && themeDefault.differs
        ? { differs: true, theme: themeDefault.theme }
        : { differs: false },
  };
}

// A reset layer's key as the steps the file is navigated by — the same parse
// a reset's delete goes through. `resetLayers` names only value paths, so a
// key that parses to anything else is a programming error.
function filePath(fileKey: string): ConfigPath {
  const target = parsePersistTarget(fileKey);
  if (target === null || target.scope === "preset-root") {
    throw new Error(`reset layer "${fileKey}" is not a value path`);
  }
  return persistPath(target);
}

function holds(doc: unknown, path: readonly string[]): boolean {
  const [step, ...rest] = path;
  if (step === undefined) return doc !== undefined;
  return (
    typeof doc === "object" &&
    doc !== null &&
    holds((doc as Record<string, unknown>)[step], rest)
  );
}
