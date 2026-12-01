// [LAW:single-enforcer] THE stale picks of a session: each pick it holds
// outside its setting's domain that decides its setting. A pick a staged value
// outranks decides nothing, and neither does a placement's in a preset the
// session is not on, so neither is here: the fold's answer (`DecidedBy`) says
// which picks decided.
//
// [LAW:one-source-of-truth] Read from the session's picks and the globals
// they resolve to, never from a frame, so the ⚠ a draw shows and the picks
// that draw reads are one fold: the draw after a release has no ⚠ for it.
// Whether the bar shows the setting's cell this frame is a frame's fact, so it
// is not asked: a placement its `when` hides is listed, because its pick
// decides it the moment it shows.
//
// [LAW:no-silent-failure] The setting still has a value — what lies beneath
// the pick — and the ⚠ says so from data: the setting, the spelling it holds,
// what it falls back to, and what it can hold. Beside it is the one repair.

import { sampledOneOf, type Folded } from "../themes/policy.js";
import type { DslConfig, StateWrite } from "./dsl-types.js";
import { placementOpening } from "./edit-chrome.js";
import {
  foldedSpelling,
  settingFold,
  type EffectiveGlobals,
  type Resolved,
} from "./effective-globals.js";
import type { ResolvedDomain } from "./option-domain.js";
import { describeControlDomain, domainLife } from "./setting-control.js";
import {
  placementFold,
  settingTable,
  type SettingRow,
} from "./setting-table.js";
import { settingOpening } from "./settings-menu.js";

// [LAW:types-are-the-program] The one repair a stale pick offers, by the life
// of its setting's domain, with the words its click wears. A fixed domain's
// releases the pick, so the setting draws what lies beneath it. A live
// domain's member may come back, and what the user wanted is a member, not the
// default, so its repair opens the setting's control and releases nothing.
export type StaleRepair =
  | { readonly kind: "release"; readonly label: string }
  | {
      readonly kind: "pick-another";
      readonly label: string;
      // The session writes that put the setting's control in front of the user.
      readonly opens: readonly StateWrite[];
    };

export interface StalePick {
  readonly row: SettingRow;
  // The spelling the session holds at the row's key.
  readonly held: string;
  readonly message: string;
  readonly repair: StaleRepair;
}

// What lies beneath a pick when a rule in the config decides the setting: the
// rule's answer is the draw's to settle, so no value is named.
const RULE = "the config's rule";

// [LAW:types-are-the-program] The two things a globals setting and a
// placement's do differently, each total over the row's kind: where its fold
// is read, and what opens its control.
function foldOf(
  row: SettingRow,
  effective: EffectiveGlobals,
  sessionPick: (key: string) => string | null,
): Folded<Resolved> {
  switch (row.kind) {
    case "global":
      return settingFold(effective, row.key);
    case "placement":
      return placementFold(row, sessionPick(row.key));
  }
}

function opening(row: SettingRow): readonly StateWrite[] {
  switch (row.kind) {
    case "global":
      return settingOpening(row.key);
    case "placement":
      return placementOpening(row);
  }
}

// One stale pick, from its row, the spelling held and the spelling of what
// lies beneath it (`null` under a rule).
function stalePick(
  row: SettingRow,
  held: string,
  beneath: string | null,
  domains: ReadonlyMap<string, ResolvedDomain>,
): StalePick {
  const [fallback, resetTo] =
    beneath === null ? [RULE, RULE] : [`"${beneath}"`, beneath];
  const can = `It can hold ${describeControlDomain(row.domain, domains, sampledOneOf)}`;
  const said = (holds: string): string =>
    `Setting ${row.name} holds "${held}", which it cannot hold, ` +
    `so it falls back to ${fallback}. ${holds}.`;
  const life = domainLife(row.domain);
  switch (life.kind) {
    case "fixed":
      return {
        row,
        held,
        message: said(can),
        repair: { kind: "release", label: `Reset to ${resetTo}` },
      };
    case "live":
      return {
        row,
        held,
        message: said(life.retired(held) ?? can),
        repair: {
          kind: "pick-another",
          label: "Pick another",
          opens: opening(row),
        },
      };
  }
}

export function stalePicks(
  config: DslConfig,
  effective: EffectiveGlobals,
  sessionPick: (key: string) => string | null,
): readonly StalePick[] {
  const table = settingTable(config);
  return [
    ...Object.values(table.globals),
    ...table.placementsOf(effective.preset),
  ].flatMap((row) => {
    const { value, decidedBy } = foldOf(row, effective, sessionPick);
    return decidedBy.kind === "stale"
      ? [stalePick(row, decidedBy.raw, foldedSpelling(value), table.domains)]
      : [];
  });
}
