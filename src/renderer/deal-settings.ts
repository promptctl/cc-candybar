import { presetOf } from "../config/effective-globals.js";
import type { DealScope, SettingWrite } from "../config/action";
import type { DslConfig } from "../config/dsl-types";
import { configOptionDomains } from "../config/edit-chrome";
import {
  dealOptions,
  settingTable,
  type SettingRow,
} from "../config/setting-table";
import { BadVerbArgs } from "../daemon/foundations/verb-error";
import { qualifiedLook } from "../config/placement-identity";
import { settingSeed } from "../config/setting-seed";
import { parseUnavailable, randomOther } from "../render/option-ring";
import type { Tick } from "../utils/instant";
import { visibleSettings } from "./setting-drafts";

export interface DealPick extends SettingWrite {
  readonly options: readonly string[];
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
  const visible = visibleSettings(config, pick);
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
  const active = [...table.placementsIn(presetOf(config, pick).value).values()];
  const selected = new Set<(typeof active)[number]>();
  for (const name of scope.placements ?? []) {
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
  for (const row of selected) writes.push(propose(row));
  return writes;
}
