import type { DealScope, SettingWrite } from "../config/action";
import { settingSpelling, type DslConfig } from "../config/dsl-types";
import { DEFAULT_DSL_CONFIG } from "../config/default-dsl-config";
import { presetOf } from "../config/effective-globals";
import { SETTINGS } from "../config/setting-projections";
import { BUNDLED_DEAL_SCOPE } from "../config/settings-menu";
import { configOptionDomains } from "../config/edit-chrome";
import {
  dealOptions,
  settingTable,
  type PlacementRow,
  type SettingRow,
  type SettingTable,
} from "../config/setting-table";
import { BadVerbArgs } from "../daemon/foundations/verb-error";
import { addressScope, qualifiedLook } from "../config/placement-identity";
import { settingSeed } from "../config/setting-seed";
import { parseUnavailable, randomOther } from "../render/option-ring";
import type { Tick } from "../utils/instant";
import { sessionSettings, settingDrafts } from "./setting-drafts";
import { colorAdjustmentKey } from "../themes/palette-resolvers";
import { selectedPlacementStyle, type StyleSet } from "../themes/policy";

export interface DealPick extends SettingWrite {
  readonly options: readonly string[];
}

// [LAW:one-source-of-truth] Deal and Reset look address the same placement
// rows, including qualified built-in looks and placements hidden by a rule.
function dealPlacementRows(
  table: SettingTable,
  preset: string,
  names: readonly string[],
): ReadonlySet<PlacementRow> {
  const active = table.placements.filter((row) => row.preset === preset);
  const selected = new Set<PlacementRow>();
  for (const name of names) {
    const matching = active.filter(
      (row) =>
        row.setting === name || (row.look && qualifiedLook(row.look) === name),
    );
    if (!matching.length)
      throw new BadVerbArgs(
        `deal: no placement declares "${name}" in the active preset`,
      );
    for (const row of matching) selected.add(row);
  }
  return selected;
}

// A saved Deal sits beneath the session. Clear picks where the file already
// gives the default and stage the default wherever clearing would reveal a
// saved look. A theme or style expression has no dealt value to replace.
export function resetDealSettings(
  config: DslConfig,
  pick: (key: string) => string | null,
): ReadonlyMap<string, string | null> {
  const preset = presetOf(config, pick).value;
  const presetOnly = (key: string) =>
    key === SETTINGS.preset.sessionKey ? preset : null;
  const configured = sessionSettings(config, presetOnly).values();
  const defaults = sessionSettings(DEFAULT_DSL_CONFIG, presetOnly).values();
  const resets = new Map<string, string | null>();
  for (const key of BUNDLED_DEAL_SCOPE.globals)
    resets.set(
      key,
      configured.get(key) === null ? null : (defaults.get(key) ?? null),
    );

  // Compare each field under the restored theme, just as Save does.
  const drafts = settingDrafts(
    config,
    (key) => resets.get(key) ?? presetOnly(key),
  );
  const changed = new Set<string>(drafts.map((d) => d.sessionKey));
  for (const key of resets.keys()) if (!changed.has(key)) resets.set(key, null);

  for (const row of dealPlacementRows(
    settingTable(config),
    preset,
    BUNDLED_DEAL_SCOPE.placements,
  )) {
    const value = settingSpelling(row.decl.default);
    resets.set(row.key, value === settingSpelling(row.beneath) ? null : value);
  }
  return resets;
}

type PlacementDraw = readonly [row: PlacementRow, pick: DealPick];
type Body<T> = readonly [theme: T, style: T, variation: T, shade: T];
type BodyLook = Body<string>;
type BodyOptions = Body<readonly string[]>;

function mapBody<T, U>(
  [theme, style, variation, shade]: Body<T>,
  map: (value: T) => U,
): Body<U> {
  return [map(theme), map(style), map(variation), map(shade)];
}

function optionsFromLanding({ options, value }: DealPick): readonly string[] {
  const start = options.indexOf(value);
  return [...options.slice(start), ...options.slice(0, start)];
}

// Search lazily. A collision normally tests a handful of candidates and the
// product of all the settings never needs to be materialized.
function firstUnusedLook(
  [themes, styles, variations, shades]: BodyOptions,
  used: ReadonlySet<string>,
  keyOf: (look: BodyLook) => string,
): BodyLook | undefined {
  for (const shade of shades)
    for (const variation of variations)
      for (const style of styles)
        for (const theme of themes) {
          const look: BodyLook = [theme, style, variation, shade];
          if (!used.has(keyOf(look))) return look;
        }
  return undefined;
}

// [LAW:decomposition] Pick distinct body looks here. Endcaps and seams only
// change edges and may be hidden, so those reels keep their own landings.
function varyBodyLooks(
  draws: readonly PlacementDraw[],
  shown: ReadonlyMap<string, string | null>,
  styles: StyleSet,
): ReadonlyMap<string, string> {
  const placements = new Map<string, PlacementDraw[]>();
  for (const draw of draws) {
    const address = addressScope(draw[0]);
    const held = placements.get(address);
    if (held === undefined) placements.set(address, [draw]);
    else held.push(draw);
  }
  const usedThemes = new Set<string>();
  const usedLooks = new Set<string>();
  const values = new Map<string, string>();
  const keyOf = ([theme, style, variation, shade]: BodyLook): string => {
    // Deal's concrete style options already exclude following the bar.
    const adjustment = styles[selectedPlacementStyle(style)!]!;
    return JSON.stringify([
      theme,
      colorAdjustmentKey(adjustment),
      variation,
      shade,
    ]);
  };
  // [LAW:no-ambient-temporal-coupling] Layout order cannot decide which
  // placement gets a colliding first choice at the same receipt.
  for (const address of [...placements.keys()].sort()) {
    const byLook = new Map(
      placements.get(address)!.map(([row, pick]) => [row.look, pick]),
    );
    const theme = byLook.get("theme");
    const style = byLook.get("paletteStyle");
    const variation = byLook.get("variation");
    const shade = byLook.get("shade");
    if (!theme || !style || !variation || !shade) continue;

    const body: Body<DealPick> = [theme, style, variation, shade];
    const options = mapBody(body, (pick) => {
      const all = optionsFromLanding(pick);
      const current = shown.get(pick.key);
      return {
        all,
        changed: all.filter(
          (value) => value === pick.value || value !== current,
        ),
      };
    });
    const all = mapBody(options, (option) => option.all);
    const changed = mapBody(options, (option) => option.changed);
    const newTheme =
      changed[0].find((name) => !usedThemes.has(name)) ??
      all[0].find((name) => !usedThemes.has(name));
    const look: BodyLook =
      newTheme === undefined
        ? (firstUnusedLook(changed, usedLooks, keyOf) ??
          firstUnusedLook(all, usedLooks, keyOf) ?? [
            theme.value,
            style.value,
            variation.value,
            shade.value,
          ])
        : [newTheme, style.value, variation.value, shade.value];
    usedThemes.add(look[0]);
    usedLooks.add(keyOf(look));
    body.forEach((pick, index) => values.set(pick.key, look[index]!));
  }
  return values;
}

// [LAW:single-enforcer] A deal only proposes ordinary writes. The transaction
// checks the complete batch against the live configuration before landing it.
export function dealSettings(
  config: DslConfig,
  scope: DealScope,
  pick: (key: string) => string | null,
  received: Tick,
  frame: readonly string[],
): DealPick[] {
  const table = settingTable(config);
  const settings = sessionSettings(config, pick);
  const visible = settings.values();
  const domains = configOptionDomains(config);
  const propose = (
    row: SettingRow,
    ruled = "",
    unavailable = "[]",
  ): DealPick => {
    const members = dealOptions(row, domains);
    if (!members.length)
      throw new BadVerbArgs(`deal: ${row.name} has no option list`);
    const blocked = parseUnavailable(unavailable, members);
    if (!blocked.ok)
      throw new BadVerbArgs(`deal: ${row.name}: ${blocked.problem}`);
    const options = blocked.members.length
      ? members.filter((m) => !blocked.members.includes(m))
      : members;
    if (!options.length)
      throw new BadVerbArgs(`deal: no available options for ${row.name}`);
    const index = options.indexOf(visible.get(row.key) ?? ruled);
    const seed = settingSeed(received, row.key);
    return {
      key: row.key,
      options,
      value: options[randomOther(seed, options.length, index)]!,
    };
  };
  const globals = scope.globals ?? [];
  if (frame.length !== globals.length * 2)
    throw new BadVerbArgs(
      "deal: each global needs its rule seed and unavailable members",
    );
  const writes = globals.map((key, index) => {
    const row = Object.hasOwn(table.globals, key)
      ? table.rows.get(key)
      : undefined;
    if (!row) throw new BadVerbArgs(`deal: unknown global setting "${key}"`);
    return propose(row, frame[2 * index]!, frame[2 * index + 1]!);
  });
  const selected = dealPlacementRows(
    table,
    settings.globals.preset,
    scope.placements ?? [],
  );
  const placements = Array.from(
    selected,
    (row): PlacementDraw => [row, propose(row)],
  );
  const varied = varyBodyLooks(placements, visible, config.styles);
  for (const [, pick] of placements)
    writes.push({ ...pick, value: varied.get(pick.key) ?? pick.value });
  return writes;
}
