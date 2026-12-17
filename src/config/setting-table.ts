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
  type FieldDomain,
} from "./setting-control.js";
import type { MemberDomain } from "./member-domain.js";
import { qualifiedLook } from "./placement-identity.js";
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

const FREE_TEXT: FieldDomain = { kind: "text" };

// [LAW:one-source-of-truth] What a key holds, asked of the rows once: its
// setting's domain, or, at a key no setting is declared at, free text, which
// is whatever a click wrote there. A reader that asks only what a key can hold
// asks here, so none of them meets a missing row.
export function keyDomain(
  rows: SettingTable["rows"],
  key: string,
): FieldDomain {
  const row = rows.get(key);
  return row === undefined ? FREE_TEXT : row.domain;
}

export function memberDomainOf(domain: FieldDomain): MemberDomain | undefined {
  return domain.kind === "multiple" ? domain.multiple : undefined;
}

// A placement's setting: its row, beside the slot it was minted from — the
// preset and placement it belongs to and the value its file gives it, which
// is what lies beneath a pick.
export interface PlacementRow extends SettingRow, PlacementSlot {
  readonly parse: (raw: string) => SettingValue | null;
}

export interface SettingTable {
  // Every setting's row by its session key: what parses and offers its
  // values. A per-segment key is shared by every preset placing the address,
  // and the value beneath its pick is each preset's own, so that lives only
  // on the preset's row in `placements`.
  readonly rows: ReadonlyMap<string, SettingRow>;
  // The globals settings, each by its name — which is its session key.
  readonly globals: Readonly<Record<SettingName, SettingRow>>;
  // The placement settings of every preset's layout, each once per preset.
  readonly placements: readonly PlacementRow[];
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
  // nodes of one tree: a preset and a key name one placement's value, so they
  // are one row. The key is an address every preset placing it shares, and
  // each preset's row keeps the value its own tree holds beneath the pick.
  const placementsByTree = new Map(
    presetNames(config.presets).flatMap((preset) =>
      [...walkNodes(presetRoot(config, preset).node)].flatMap((node) =>
        node.kind === "segment" && node.drafts
          ? placementRows(node.drafts).map(
              (row) => [`${preset}\0${row.key}`, row] as const,
            )
          : [],
      ),
    ),
  );
  const placements = [...placementsByTree.values()];
  const table: SettingTable = {
    // One row per key: every preset's row of an address parses its pick by
    // the one segment's declaration.
    rows: new Map<string, SettingRow>([
      ...Object.values(globals).map((row) => [row.key, row] as const),
      // Every preset's row of a key parses by the one declaration, so any
      // stands for it.
      ...placements.toReversed().map((row) => [row.key, row] as const),
    ]),
    globals,
    placements,
  };
  TABLES.set(config, table);
  return table;
}
