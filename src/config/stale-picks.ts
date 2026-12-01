// [LAW:single-enforcer] THE stale picks of a session: each pick it holds
// outside its setting's domain that decides what the bar draws. A pick a
// staged value outranks decides nothing, and neither does a placement's in a
// preset the session is not on, so neither is here: the fold's answer
// (`DecidedBy`) says which picks decided.
//
// [LAW:one-source-of-truth] Read from the session's picks and the globals
// they resolve to, never from a frame, so the ⚠ a draw shows and the picks
// that draw reads are one fold: the draw after a release has no ⚠ for it.
//
// [LAW:no-silent-failure] The bar still draws — what lies beneath the pick —
// and the ⚠ says so from data: the setting, the spelling it holds, what the
// bar wears instead, and what the setting can hold. Beside it is the one
// click that repairs it.

import type { SessionId } from "../daemon/foundations/session-id.js";
import { VERB_RELEASE_PICK, VERB_SET_STATE } from "../click/wire.js";
import { diagnosticSpan, type DiagnosticSpan } from "../render/diagnostics.js";
import { actionTarget } from "../render/drawn-link.js";
import { retiredThemeSentence, sampledOneOf } from "../themes/policy.js";
import { DIAGNOSTICS_CLOSED, DIAGNOSTICS_VIEWING } from "./door.js";
import {
  settingSpelling,
  type DslConfig,
  type StateWrite,
} from "./dsl-types.js";
import { configOptionDomains, placementOpening } from "./edit-chrome.js";
import type { EffectiveGlobals } from "./effective-globals.js";
import type { SettingName } from "./globals-fields.js";
import type { ResolvedDomain } from "./option-domain.js";
import {
  describeControlDomain,
  type ControlDomain,
} from "./setting-control.js";
import { SETTING_NAMES } from "./setting-projections.js";
import {
  placementFold,
  settingTable,
  type SettingRow,
} from "./setting-table.js";
import { settingOpening } from "./settings-menu.js";

// [LAW:types-are-the-program] What lies beneath a pick: a value, by its
// spelling, or a rule in the config. A rule's answer is the draw's to settle,
// and one read before the draw could differ from it, so a rule names none.
export type Beneath =
  | { readonly kind: "value"; readonly spelling: string }
  | { readonly kind: "rule" };

const RULE: Beneath = { kind: "rule" };
const valued = (spelling: string): Beneath => ({ kind: "value", spelling });

// [LAW:types-are-the-program] The one repair a stale pick offers, by its
// setting's domain. A fixed domain's is a reset: release the pick, so the
// setting draws what lies beneath it. The themes are a live domain — the one
// held may be installed again, and what the user wanted is a theme, not the
// default — so theirs opens the setting's control and releases nothing.
export type StaleRepair =
  | { readonly kind: "reset"; readonly to: Beneath }
  | { readonly kind: "pick-another"; readonly opens: readonly StateWrite[] };

export interface StalePick {
  // The session key the pick is held at, and the spelling held there.
  readonly key: string;
  readonly held: string;
  // The setting, as a message names it.
  readonly setting: string;
  readonly message: string;
  readonly repair: StaleRepair;
}

// A pick that decided: its setting, the spelling the session holds, what the
// bar draws in its place, and the writes that put the setting's control in
// front of the user.
interface Decided {
  readonly row: SettingRow;
  readonly raw: string;
  readonly beneath: Beneath;
  readonly opens: () => readonly StateWrite[];
}

const rangesThemes = (
  domain: ControlDomain,
): domain is Extract<ControlDomain, { readonly themes: unknown }> =>
  typeof domain === "object" && "themes" in domain;

// What the fold left a globals setting at beneath its stale pick.
function globalBeneath(
  effective: EffectiveGlobals,
  name: SettingName,
): Beneath {
  switch (name) {
    case "theme":
    case "style":
    case "effect": {
      const selection = effective[name];
      return selection.kind === "decided" ? valued(selection.name) : RULE;
    }
    case "preset":
      return valued(effective.preset);
    default:
      return valued(settingSpelling(effective[name]));
  }
}

// What a stale spelling's setting can hold: a retired theme's successor, or
// the domain.
function holds(
  { row, raw }: Decided,
  domains: ReadonlyMap<string, ResolvedDomain>,
): string {
  const retired = rangesThemes(row.domain) ? retiredThemeSentence(raw) : "";
  return retired === ""
    ? `It can hold ${describeControlDomain(row.domain, domains, sampledOneOf)}`
    : retired;
}

const wears = (beneath: Beneath): string =>
  beneath.kind === "value"
    ? `"${beneath.spelling}"`
    : "what the config's rule names";

const NONE: readonly StalePick[] = [];

export function stalePicks(
  config: DslConfig,
  effective: EffectiveGlobals,
  pick: (key: string) => string | null,
): readonly StalePick[] {
  const table = settingTable(config);
  const decided: Decided[] = [
    ...SETTING_NAMES.flatMap((name) => {
      const by = effective.decidedBy[name];
      return by.kind === "stale"
        ? [
            {
              row: table.globals[name],
              raw: by.raw,
              beneath: globalBeneath(effective, name),
              opens: () => settingOpening(name),
            },
          ]
        : [];
    }),
    ...table.placements.flatMap((row) => {
      if (row.preset !== effective.preset) return [];
      const folded = placementFold(row, pick(row.key));
      return folded.decidedBy.kind === "stale"
        ? [
            {
              row,
              raw: folded.decidedBy.raw,
              beneath: valued(settingSpelling(folded.value)),
              opens: () => placementOpening(row),
            },
          ]
        : [];
    }),
  ];
  // A session with no stale pick never builds the config's option domains.
  if (decided.length === 0) return NONE;
  const domains = configOptionDomains(config);
  return decided.map((pick) => {
    const { row, raw, beneath } = pick;
    return {
      key: row.key,
      held: raw,
      setting: row.name,
      message:
        `Setting ${row.name} holds "${raw}", which it cannot hold, ` +
        `so the bar wears ${wears(beneath)}. ${holds(pick, domains)}.`,
      repair: rangesThemes(row.domain)
        ? { kind: "pick-another", opens: pick.opens() }
        : { kind: "reset", to: beneath },
    };
  });
}

// [LAW:effects-at-boundaries] A stale pick's repair as the viewer draws it:
// its words and the click they carry. A reset names the pick it releases by
// the spelling it was drawn over (`release-pick`). "Pick another" is one batch
// of session writes: it closes the viewer, so the bar and its menu are drawn
// again, and opens the way to the setting's control. The batch's own words
// are its first write's, the viewer's close, so the click says what it is for.
export function repairSpan(
  sessionId: SessionId,
  { key, held, setting, repair }: StalePick,
): DiagnosticSpan {
  if (repair.kind === "pick-another")
    return diagnosticSpan(
      "[Pick another]",
      actionTarget(
        [
          {
            verb: VERB_SET_STATE,
            args: [
              sessionId,
              DIAGNOSTICS_VIEWING,
              DIAGNOSTICS_CLOSED,
              ...repair.opens.flatMap((write) => [write.key, write.value]),
            ],
          },
        ],
        `pick another ${setting}`,
      ),
    );
  const to =
    repair.to.kind === "value" ? repair.to.spelling : "the config's rule";
  return diagnosticSpan(
    `[Reset to ${to}]`,
    actionTarget([{ verb: VERB_RELEASE_PICK, args: [sessionId, key, held] }]),
  );
}
