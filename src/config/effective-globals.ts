// [LAW:one-source-of-truth] The ONE resolution of a session's globals: the
// precedence chain (session pick › active preset's globals › the theme's
// default › floor) every renderer draws through.

import {
  RENDERERS,
  drawableRenderer,
  rendererOf,
  type DeclaredLane,
  type Renderer,
} from "./lanes.js";
import { settingTable, type SettingRow } from "./setting-table.js";
import { effectivePresetName, presetGlobals } from "./presets.js";
import type { DslConfig, Globals } from "./dsl-types.js";
import {
  FAMILY_NAMES,
  PER_RENDERER,
  type FamilyName,
  type MemberField,
  type KeyFor,
  isMemberField,
  perFamily,
  settingNameOf,
  VALUED_FIELDS,
  valuedRow,
  type SessionField,
  type SettingName,
  type ValuedField,
  type ValuedGlobals,
} from "./globals-fields.js";
import {
  resolveSelection,
  type StyleSelection,
  type EffectSelection,
  effectiveGlobal,
  type Folded,
} from "../themes/policy.js";
import {
  slotDomainsOf,
  type ThemeSelection,
} from "../themes/palette-resolvers.js";
import { themeDefaultsOf, underThemeDefault } from "./theme-defaults.js";

// [LAW:one-source-of-truth] The fold alone knows which picks were stale.
// A warning also needs the row that rejected the spelling, even when the
// walk knows that setting only by the name of its family.
interface RejectedPick {
  readonly row: SettingRow;
  readonly raw: string;
}
export type DrawSetting = Exclude<SettingName, MemberField> | FamilyName;
interface DrawnStalePick extends RejectedPick {
  readonly name: DrawSetting;
}

type RejectedMembers = Partial<Record<MemberField, RejectedPick>>;

// [LAW:one-source-of-truth] The payload and draw share this resolution so
// a control's label and the value shaping the bar cannot disagree.
// [LAW:types-are-the-program] Every valued field of the globals rows
// (src/config/globals-fields.ts) is here under its own name, typed by its
// row, so a setting declared there is resolved and carried with no edit to
// this file. The rest are the selections, whose folds differ by more than
// data.
export type EffectiveGlobals = ValuedGlobals & {
  // [LAW:types-are-the-program] The theme as far as it can be resolved HERE
  // (brandon-themes-dzl) — `style`'s twin one dimension over, and for the same
  // reason: a session pick and a plain `globals.palette` both
  // resolve to a `decided` arm carrying the name AND the base palette it
  // denotes, while a `globals.palette` holding a TEMPLATE resolves to an
  // `expression` arm, because the store does not hold this render's values
  // until the view is bound. So the view finishes that one rung, and is
  // therefore also the one place `theme.effective` is published — which is why
  // the payload carries no `theme` field and the server hands drawDsl no
  // separate base palette.
  readonly theme: ThemeSelection;
  // [LAW:types-are-the-program] The style as far as it can be resolved HERE
  // (brandon-looks-pe6). A session pick and a plain
  // `globals.style` both resolve to a `decided` arm; a `globals.style` holding a
  // TEMPLATE resolves to an `expression` arm, which the view finishes — so it
  // is also the one place `style.effective` is published.
  readonly style: StyleSelection;
  // The looping effect the bar wears, as far as it can be resolved here — the
  // style's twin, settled by the view under a rule for the same reason.
  readonly effect: EffectSelection;
  // The active PRESET name — effectivePresetName(sessionState.preset,
  // globals.preset, presets), collapsed to the floor if stale. Unlike every
  // other field here it is not itself a display value: it is the name of the
  // fragment whose `globals` were merged to PRODUCE the rest of this struct,
  // carried alongside so a menu label states the arrangement that actually
  // rendered [LAW:one-source-of-truth].
  readonly preset: string;
  // [LAW:one-source-of-truth] brandon-layout-edit-2gc.5 — does the config
  // FILE author a root for the active preset (candybar-config-dqe: a `+`/`-`
  // edit writes the file, so "customized" and "hand-written" are one fact by
  // design), resolved alongside `preset` because both come from the SAME
  // entry.state read, or a diagnostic could name the wrong preset after a
  // reload lands mid-render. Not itself a display value either.
  readonly presetCustomized: boolean;
  // [LAW:one-source-of-truth] The cell separator `plain` renders between
  // segments (globals.default_separator). `string | undefined`, not a resolved
  // string, precisely because its floor is NOT ours: rich-js's bundled `plain`
  // joiner owns its own glyph and pickJoiner reads undefined as "draw it as
  // bundled", so naming a floor here would be a second copy of a constant
  // that lives in rich-js.
  readonly separator: string | undefined;
  readonly stalePicks: {
    readonly common: readonly DrawnStalePick[];
    readonly members: Readonly<RejectedMembers> | undefined;
  };
};

// [LAW:types-are-the-program] A concrete renderer retains its own domain.
// For example, inForce(globals, "web").engine can only be "webkit".
type MemberValues =
  | Pick<ValuedGlobals, MemberField>
  | Readonly<RejectedMembers>;
export type InForce<
  R extends Renderer = Renderer,
  Values extends MemberValues = ValuedGlobals,
> = {
  readonly [N in FamilyName]: Values[KeyFor<N, R>];
};
export type DrawnGlobals<T extends EffectiveGlobals = EffectiveGlobals> = Omit<
  T,
  MemberField | "stalePicks"
> &
  InForce & {
    readonly drawingRenderer: Renderer;
    readonly stalePicks: readonly DrawnStalePick[];
  };

// [LAW:single-enforcer] Close the walk over one renderer, including in
// fixtures. A draw carries no other renderer's values, even at runtime.
export function drawnGlobals<T extends EffectiveGlobals>(
  effective: T,
  renderer: Renderer,
): DrawnGlobals<T> {
  // [LAW:types-are-the-program] exception: the loop copies every common
  // field once. Avoid building an array of key/value pairs at frame rate.
  const common: Record<string, unknown> = {};
  for (const key in effective)
    if (!isMemberField(key)) common[key] = effective[key];
  return Object.assign(common, inForce(effective, renderer), {
    drawingRenderer: renderer,
    stalePicks: staleOnDraw(effective.stalePicks, renderer),
  }) as DrawnGlobals<T>;
}

// [LAW:one-source-of-truth] Project rejections through the very same keys
// as the values. The usual frame has no rejected member to project.
function staleOnDraw(
  { common, members }: EffectiveGlobals["stalePicks"],
  renderer: Renderer,
): readonly DrawnStalePick[] {
  if (!members) return common;
  const rejected = inForce(members, renderer);
  return [
    ...common,
    ...FAMILY_NAMES.flatMap((name) => {
      const pick = rejected[name];
      return pick ? [{ ...pick, name }] : [];
    }),
  ];
}

// [LAW:single-enforcer] The lane declaration selects by the renderer the
// session can draw on (declaredLane). Animation and templates select by the
// renderer actually drawing the session.
export function inForce<R extends Renderer, Values extends MemberValues>(
  effective: Values,
  renderer: R,
): InForce<R, Values> {
  // [LAW:types-are-the-program] exception: the callback widens its name
  // to a union, but each result comes from that family's own field.
  return perFamily(
    (name) => effective[PER_RENDERER[name].key(renderer)],
  ) as InForce<R, Values>;
}

// [LAW:one-type-per-behavior] Payload members and draw projections publish
// the same shape. Their keys differ because their lifetimes do.
export type EffectiveInputsOf<
  K extends string,
  Values extends Record<K, unknown>,
> = {
  readonly [N in K]: { readonly effective: Values[N] };
};
export function publishEffective<
  K extends string,
  Values extends Record<K, unknown>,
>(names: readonly K[], values: Values): EffectiveInputsOf<K, Values> {
  // [LAW:types-are-the-program] exception: fromEntries widens each value
  // to a union. Each input wraps just the value indexed by its own name.
  return Object.fromEntries(
    names.map((name) => [name, { effective: values[name] }]),
  ) as EffectiveInputsOf<K, Values>;
}

export const inForceInputs = (settings: InForce) =>
  publishEffective(FAMILY_NAMES, settings);

// [LAW:single-enforcer] The lane a session's renderer selects admits its
// feed, however that renderer was chosen: a click, a config file or a preset.
// The renderer is the one the session can draw on (drawableRenderer), given
// whether its agent shows its statusline.
export function declaredLane(
  effective: Pick<EffectiveGlobals, "renderer" | MemberField>,
  statuslineShown: boolean,
): DeclaredLane {
  const renderer = drawableRenderer(effective.renderer, statuslineShown);
  const { lane } = RENDERERS[renderer];
  if (lane === "window")
    return {
      lane,
      // [LAW:types-are-the-program] The window lane's own renderer, named by
      // the lane, so its engine is typed as the window's.
      engine: inForce(effective, rendererOf(lane)).engine,
      windowPlacement: "inset",
    };
  const { engine } = inForce(effective, renderer);
  return engine === "webkit" ? { lane, engine } : { lane };
}

// [LAW:one-type-per-behavior] THE fold for one valued field: the session's
// pick over the config default over the row's floor — every valued field is
// this with its own row, so the precedence
// cannot land on one field and miss another. A config-only field has no pick
// rung, so the session is not asked for one.
function resolveValued<K extends ValuedField>(
  field: K,
  sessionPick: (key: string) => string | null,
  globals: Globals,
): Folded<ValuedGlobals[K]> {
  const row = valuedRow(field);
  return effectiveGlobal(
    row.kind === "session"
      ? sessionPick(settingNameOf(field as SessionField))
      : null,
    globals[field] as ValuedGlobals[K] | undefined,
    row.floor,
    row.parse,
  );
}

// [LAW:one-source-of-truth] The active preset a session's picks resolve to —
// the first rung of the resolution below.
export function presetOf(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
): Folded<string> {
  return effectivePresetName(
    // [LAW:one-source-of-truth] Read under the key a preset pick is written
    // under.
    sessionPick(settingNameOf("preset")),
    config.globals.preset,
    config.presets,
  );
}

// [LAW:one-source-of-truth] THE resolution — one function, so the precedence
// chain uses the session’s pick and whether the active preset was customized.
// [LAW:no-mode-explosion] A fresh session supplies empty picks to this same resolver.
export function resolveEffectiveGlobals(
  config: DslConfig,
  sessionPick: (key: string) => string | null,
  presetCustomized: (preset: string) => boolean,
): EffectiveGlobals {
  // The preset resolves FIRST: every field below reads globals, and which
  // globals is exactly what the preset decides.
  const preset = presetOf(config, sessionPick);
  const declared = presetGlobals(config, preset.value);
  // The theme resolves before the look, because the look's config-default
  // rung is the THEME's default folded under the declared globals
  // (src/config/theme-defaults.ts): which theme decides which fragment.
  // [LAW:one-source-of-truth] Every pick is read under the key the settings
  // write it under.
  const domains = slotDomainsOf(config.styles);
  const theme = resolveSelection(
    sessionPick(settingNameOf("palette")),
    declared.palette,
    domains.palette,
  );
  const globals = underThemeDefault(
    declared,
    themeDefaultsOf(theme.value, config.themeDefaults),
  );
  const valued = VALUED_FIELDS.map(
    (field) => [field, resolveValued(field, sessionPick, globals)] as const,
  );
  const style = resolveSelection(
    sessionPick(settingNameOf("style")),
    globals.style,
    domains.style,
  );
  const effect = resolveSelection(
    sessionPick(settingNameOf("effect")),
    globals.effect,
    domains.effect,
  );
  const common: DrawnStalePick[] = [];
  let members: RejectedMembers | undefined;
  const note = (name: SettingName, { decidedBy }: Folded<unknown>) => {
    if (decidedBy.kind !== "stale") return;
    const pick = {
      raw: decidedBy.raw,
      row: settingTable(config).globals[name],
    };
    if (isMemberField(name)) (members ??= {})[name] = pick;
    else common.push({ name, ...pick });
  };
  for (const [field, folded] of valued)
    if (valuedRow(field).kind === "session")
      note(settingNameOf(field as SessionField), folded);
  note(settingNameOf("preset"), preset);
  note(settingNameOf("palette"), theme);
  note(settingNameOf("style"), style);
  note(settingNameOf("effect"), effect);
  return {
    ...(Object.fromEntries(
      valued.map(([field, folded]) => [field, folded.value]),
    ) as ValuedGlobals),
    preset: preset.value,
    presetCustomized: presetCustomized(preset.value),
    theme: theme.value,
    style: style.value,
    effect: effect.value,
    stalePicks: { common, members },
    // [LAW:one-source-of-truth] The separator has no session half: the
    // config's value is the whole chain.
    separator: globals.default_separator,
  };
}
