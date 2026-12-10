import type { DealScope, SettingWrite } from "../config/action";
import type { DslConfig } from "../config/dsl-types";
import { configOptionDomains } from "../config/edit-chrome";
import { controlOptions } from "../config/setting-control";
import { settingTable, type SettingRow } from "../config/setting-table";
import { BadVerbArgs } from "../daemon/foundations/verb-error";
import { randomOther } from "../render/option-ring";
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
): SettingWrite[] {
  const table = settingTable(config);
  const visible = visibleSettings(config, pick);
  const domains = configOptionDomains(config);
  const propose = (row: SettingRow): SettingWrite => {
    const options = controlOptions(row.domain, domains);
    if (!options?.length)
      throw new BadVerbArgs(`deal: ${row.name} has no option list`);
    const index = options.indexOf(visible.get(row.key) ?? "");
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
  const writes = (scope.globals ?? []).map((key) => {
    const row = Object.hasOwn(table.globals, key)
      ? table.rows.get(key)
      : undefined;
    if (!row) throw new BadVerbArgs(`deal: unknown global setting "${key}"`);
    return propose(row);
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
    writes.push(...matching.map(propose));
  }
  return writes;
}
