import type { DealScope, SettingWrite } from "../config/action";
import type { DslConfig } from "../config/dsl-types";
import { configOptionDomains } from "../config/edit-chrome";
import { controlOptions } from "../config/setting-control";
import { settingTable, type SettingRow } from "../config/setting-table";
import { BadVerbArgs } from "../daemon/foundations/verb-error";
import { parseUnavailable, randomOther } from "../render/option-ring";
import type { Tick } from "../utils/instant";
import { visibleSettings } from "./setting-drafts";

// Each setting gets its own stream, so adding a placement leaves its neighbours'
// draws reproducible at the same click receipt.
export function settingSeed(received: Tick, key: string): number {
  let seed = Math.round(received * 1000);
  for (const char of key)
    seed = Math.imul(seed ^ char.codePointAt(0)!, 16777619);
  return seed >>> 0;
}

// [LAW:single-enforcer] A deal only proposes ordinary writes. The transaction
// checks the complete batch against the live configuration before landing it.
export function dealSettings(
  config: DslConfig,
  scope: DealScope,
  pick: (key: string) => string | null,
  received: Tick,
  frame: readonly string[],
): SettingWrite[] {
  const table = settingTable(config);
  const visible = visibleSettings(config, pick);
  const domains = configOptionDomains(config);
  const propose = (
    row: SettingRow,
    ruled = "",
    unavailable = "[]",
  ): SettingWrite => {
    const members = controlOptions(row.domain, domains);
    if (!members?.length)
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
      value:
        options[
          index < 0
            ? seed % options.length
            : randomOther(seed, options.length, index)
        ]!,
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
  const active = table.placements.filter(
    (row) => row.preset === visible.get("preset"),
  );
  for (const name of scope.placements ?? []) {
    const matching = active.filter((row) => row.setting === name);
    if (!matching.length)
      throw new BadVerbArgs(
        `deal: no placement declares "${name}" in the active preset`,
      );
    for (const row of matching) writes.push(propose(row));
  }
  return writes;
}
