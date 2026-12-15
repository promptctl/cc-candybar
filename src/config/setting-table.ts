// [LAW:one-source-of-truth] THE settings of one config, keyed by the session
// key a pick is held at: one row for every globals setting and one for every
// placement's setting in every preset. Only a setting declares a domain — the
// installed themes, the config's styles and presets, the effect catalogue, a
// list of words, an integer range, the placement themes — and its row holds
// that domain and the one parse a pick crosses into it. The fold, the step
// click, the loader's checks and the stale warning all read a pick through
// its row, so none of them reads a raw spelling its own way.
//
// A plain `state` variable declares no domain: whatever a click wrote is its
// value, read as stored. One key has one owner, so a `state` variable over a
// setting's key is refused at load (loader/setting-keys.ts).
//
// [LAW:one-way-deps] Built from a loaded config, the one edit chrome produced
// (its draft slots are the placement rows), so it sits above the config types
// and the control generator and below the loader's checks and the render.

import {
  PLACEMENT_LOOK_SETTINGS,
  type DraftSlot,
  parseSettingSpelling,
  walkNodes,
  type DslConfig,
  type PlacementSlot,
  type SettingDecl,
  type SettingValue,
} from "./dsl-types.js";
import {
  GLOBAL_FIELDS,
  CONTROLLED_FIELDS,
  settingControlDomain,
  settingNameOf,
  type ControlledField,
  type SettingName,
} from "./globals-fields.js";
import {
  controlDeclOf,
  controlOptions,
  type ControlDomain,
} from "./setting-control.js";
import type { MemberDomain } from "./member-domain.js";
import { qualifiedLook, type PlacementAddress } from "./placement-identity.js";
import { presetMember, presetNames, presetRoot } from "./presets.js";
import {
  FACING_ENDS,
  FOLLOW_BAR,
  foldSetting,
  heldBy,
  installedTheme,
  namedEffect,
  namedStyle,
  type Folded,
} from "../themes/policy.js";

// [LAW:types-are-the-program] What a parse admits: a value of the setting's
// own type. Never null, which is the parse's "outside the domain".
export type Admitted = string | number | boolean | object;

// One setting: the key a pick is held at, how a message names it, what it
// can hold, and the parse a pick crosses into that domain.
export interface SettingRow {
  readonly key: string;
  readonly name: string;
  readonly domain: ControlDomain;
  readonly look?: (typeof PLACEMENT_LOOK_SETTINGS)[number];
  readonly parse: (raw: string) => Admitted | null;
}

// [LAW:single-enforcer] Both the draw at click receipt and the visible reel
// use concrete placement looks. A stopped seam must keep its shape even
// while the neighbour or the bar is still spinning.
export function dealOptions(
  row: SettingRow,
  domains: Parameters<typeof controlOptions>[1],
): readonly string[] {
  const options = controlOptions(row.domain, domains);
  if (row.look === undefined) return options;
  const inherit = row.look === "seam" ? FACING_ENDS : FOLLOW_BAR;
  return options.filter((name) => name !== inherit);
}

export function memberDomainOf(
  row: SettingRow | undefined,
): MemberDomain | undefined {
  const domain = row?.domain;
  return domain?.kind === "multiple" ? domain.multiple : undefined;
}

// A placement's setting as every arrangement placing its address shares
// it: the row its key is held at, the address, and the declaration.
export interface PlacementSetting extends SettingRow, PlacementAddress {
  readonly setting: string;
  readonly decl: SettingDecl;
  readonly parse: (raw: string) => SettingValue | null;
}

// The same setting in one arrangement: beside the slot it was minted from,
// the preset whose tree holds it and the value the levels give it there,
// which is what lies beneath a pick.
export interface PlacementRow extends PlacementSetting, PlacementSlot {}

export interface SettingTable {
  // Every setting's row by its session key. A placement's names no
  // arrangement, so no value beneath a pick can be read off it.
  readonly rows: ReadonlyMap<string, SettingRow | PlacementSetting>;
  // The globals settings, each by its name — which is its session key.
  readonly globals: Readonly<Record<SettingName, SettingRow>>;
  // Every placement setting any arrangement holds, each once.
  readonly placementSettings: readonly PlacementSetting[];
  // The placement settings of one preset's arrangement, by key.
  readonly placementsIn: (preset: string) => ReadonlyMap<string, PlacementRow>;
}

type SettingConfig = Pick<DslConfig, "styles"> &
  Parameters<typeof presetRoot>[0];

// [LAW:parse-dont-validate] A valued setting owns its parser. Selection
// names resolve against the installed theme and effect catalogues or the
// styles and presets in this config. A theme pick only needs its name here.
function globalParse(
  config: SettingConfig,
  field: ControlledField,
): (raw: string) => Admitted | null {
  const row = GLOBAL_FIELDS[field];
  if (row.kind === "session") return row.parse;
  switch (row.sessionKey) {
    case "theme":
      return installedTheme;
    case "style":
      return (raw) => namedStyle(raw, config.styles);
    case "effect":
      return namedEffect;
    case "preset":
      return presetMember(config.presets);
  }
}

// A placement's row from the slot edit chrome minted for it.
export function placementRow(
  slot: PlacementSlot,
  look?: SettingRow["look"],
): PlacementRow {
  return {
    ...slot,
    look,
    name: `"${slot.setting}" of placement "${slot.id}"`,
    domain: controlDeclOf(slot.decl).domain,
    parse: (raw) => parseSettingSpelling(slot.decl, raw) ?? null,
  };
}

// [LAW:one-type-per-behavior] A placement setting's fold: the precedence
// every setting folds through, with the placement's own value beneath the
// pick.
export function placementFold(
  row: PlacementRow,
  raw: string | null,
): Folded<SettingValue> {
  return foldSetting(heldBy(raw, row.parse), row.beneath);
}

// [LAW:one-source-of-truth] A label can bind its ordinary look name to a
// qualified draft. Index the slot the placement actually wears so the deal
// and its reel can distinguish that look from an author's namesake.
export function placementRows(
  drafts: Readonly<Record<string, DraftSlot>>,
): PlacementRow[] {
  const looks = new Map(
    PLACEMENT_LOOK_SETTINGS.map(
      (look) =>
        [drafts[qualifiedLook(look) ?? look] ?? drafts[look], look] as const,
    ),
  );
  return Object.values(drafts).map((slot) =>
    placementRow(slot, looks.get(slot)),
  );
}

const TABLES = new WeakMap<SettingConfig, SettingTable>();

// [LAW:one-source-of-truth] Derived from the config, never stored beside it:
// memoised by the config object it was read from.
export function settingTable(config: SettingConfig): SettingTable {
  const known = TABLES.get(config);
  if (known !== undefined) return known;
  const globals = Object.fromEntries(
    CONTROLLED_FIELDS.map((field) => {
      const name: SettingName = settingNameOf(field);
      const row: SettingRow = {
        key: name,
        name,
        domain: settingControlDomain(field),
        parse: globalParse(config, field),
      };
      return [name, row];
    }),
  ) as Record<SettingName, SettingRow>;
  // A name label reads its placement's slots, so one slot can sit on two
  // nodes; the key names one value, so it is one row in an arrangement.
  const byPreset = new Map(
    presetNames(config.presets).map((preset) => [
      preset,
      new Map(
        [...walkNodes(presetRoot(config, preset).node)].flatMap((node) =>
          node.kind === "segment" && node.drafts
            ? placementRows(node.drafts).map((row) => [row.key, row] as const)
            : [],
        ),
      ),
    ]),
  );
  // [LAW:one-source-of-truth] A key names an address, whose segment's one
  // declaration gives every arrangement placing it the same parse and
  // domain, so any of its rows stands for them all: the first is kept.
  const placementSettings = new Map<string, PlacementSetting>();
  for (const rows of byPreset.values())
    for (const [key, row] of rows)
      if (!placementSettings.has(key)) placementSettings.set(key, row);
  const table: SettingTable = {
    rows: new Map<string, SettingRow | PlacementSetting>([
      ...Object.values(globals).map((row) => [row.key, row] as const),
      ...placementSettings,
    ]),
    globals,
    placementSettings: [...placementSettings.values()],
    placementsIn: (preset) => {
      const rows = byPreset.get(preset);
      // [LAW:no-silent-failure] Only a preset the config renders has an
      // arrangement; asking for another is a caller's bug.
      if (rows === undefined)
        throw new Error(`no arrangement for preset ${JSON.stringify(preset)}`);
      return rows;
    },
  };
  TABLES.set(config, table);
  return table;
}
