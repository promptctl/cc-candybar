// [LAW:one-type-per-behavior] THE control for a setting, generated from its
// declaration (brandon-settings-coverage-g4p.zoj). Two sources declare
// settings — a segment's per-placement `settings` (configure mode,
// src/config/edit-chrome.ts) and the config's `globals` (the settings menu,
// src/config/settings-menu.ts) — and both hand their declaration to this one
// generator, so a flag is the same toggle, a range the same stepper and a
// list of names the same picker wherever a setting is changed from the bar.
// Where the control is placed stays with each caller; what it IS lives here.
//
// [LAW:one-way-deps] It knows actions, option domains and the disclosure
// helpers — nothing about menus, presets or edit chrome — so both callers
// depend down onto it.

import { SETTINGS_NS } from "./reserved-names.js";

import { IMPLIED_MEMBER_DOMAINS } from "./dsl-types.js";
import type { MemberDomain } from "./member-domain.js";
import type { ActionDecl } from "./action.js";
import {
  DISCLOSURE_CLOSED,
  disclosureCycleAction,
  disclosureStateVar,
  escapeTemplateLiteral,
} from "./disclosure.js";
import {
  FIRST_PAGE,
  menuActionName,
  menuPageKey,
  PAGE_HOLDING_CURRENT,
} from "./menu-keys.js";
import type {
  DisclosureRef,
  SettingDecl,
  SettingRange,
  VariableDecl,
} from "./dsl-types.js";
import {
  PLACEMENT_THEMES,
  resolveOptionDomain,
  type OptionDomain,
  type ResolvedDomain,
} from "./option-domain.js";
import { BOOLEAN_MEMBERS, oneOf } from "../themes/policy.js";

export const controlApply = (name: string): string =>
  `${SETTINGS_NS}apply.${name}`;

// [LAW:types-are-the-program] What a control can range: a flag, a bounded
// integer, the members of an option domain — a registered name ("styles",
// "presets", …) or an inline list of words — themes, or independently selected members.
// Every declaration projects onto a domain, and the shape of
// the control follows from the arm alone. Themes are an arm of their own
// because a theme is chosen by looking at it (brandon-theme-swatch-8v9r): its
// control is the theme picker, swatches and a demo, never a list of names. The
// two domains whose members are themes are the arm's whole range.
export type ThemeDomain = "themes" | typeof PLACEMENT_THEMES;
export type ControlDomain =
  | "bool"
  | (SettingRange & { readonly multipleOf?: number })
  | { readonly from: OptionDomain }
  | { readonly themes: ThemeDomain }
  | { readonly multiple: MemberDomain };

// [LAW:single-enforcer] A step is a displacement on the setting's grid.
// The loader and signed click handler check the displacement before clamping.
export function stepDeltaIssue(
  domain: ControlDomain | "text" | undefined,
  by: number,
): string | null {
  const step =
    typeof domain === "object" && "min" in domain
      ? domain.multipleOf
      : undefined;
  return step !== undefined && by % step !== 0
    ? `step delta must be a multiple of ${step}, got ${by}`
    : null;
}

// Each arm of a control domain by name, so what varies by arm is a table
// the compiler holds to every arm.
interface ControlArms {
  readonly bool: "bool";
  readonly range: Extract<ControlDomain, SettingRange>;
  readonly from: { readonly from: OptionDomain };
  readonly themes: { readonly themes: ThemeDomain };
  readonly multiple: { readonly multiple: MemberDomain };
}
type ControlArm = keyof ControlArms;
type ByArm<R> = { readonly [K in ControlArm]: (domain: ControlArms[K]) => R };

// [LAW:single-enforcer] The one place a control domain's arm is asked.
function armOf(domain: ControlDomain): ControlArm {
  if (domain === "bool") return "bool";
  if ("min" in domain) return "range";
  if ("from" in domain) return "from";
  return "themes" in domain ? "themes" : "multiple";
}

// [LAW:dataflow-not-control-flow] A per-arm table read at a domain's arm.
const byArm = <R>(table: ByArm<R>, domain: ControlDomain): R =>
  (table[armOf(domain)] as (d: ControlDomain) => R)(domain);

export interface ControlDecl {
  readonly label: string;
  readonly domain: ControlDomain;
  // The declared variable saying why the session cannot set it, "" where it
  // can: every action the control writes its setting through names it, so
  // each is drawn without a link there. Absent for one every session may set.
  readonly unavailable?: string;
}

// [LAW:types-are-the-program] What the generator hands back, discriminated by
// whether the control opens anything: an `inline` control is one cell of its
// row; a `picker` opens a list of its options — `◀ label ▶`, whose arrows step
// and whose label opens a plain list of every option (brandon-menu-ia-q30.jl1),
// or the theme picker, whose label and swatch open a row of swatches over a
// demo of the selected theme — and carries that list: the disclosure it opens
// on and the template of each of its rows. The caller hangs the list on the
// control (`disclosureNode`), with any rows of its own beneath it in the same
// body, so they open, close and lead with one ✕ together. Either way it
// carries the actions and state variables its templates name, so the two
// cannot be separated.
interface AffordanceParts {
  readonly template: string;
  readonly actions: Readonly<Record<string, ActionDecl>>;
  readonly variables: Readonly<Record<string, VariableDecl>>;
}
export interface PickerList {
  readonly ref: DisclosureRef;
  readonly rows: readonly string[];
}
export type Affordance =
  | (AffordanceParts & { readonly kind: "inline" })
  | (AffordanceParts & { readonly kind: "picker"; readonly list: PickerList });

// Ordered choices shared by controls and settings actions. A stepper and a
// multi-select have distinct operations and do not declare an option list.
export function controlOptions(
  domain: ControlDomain,
  perConfigDomains: ReadonlyMap<string, ResolvedDomain>,
): readonly string[] | undefined {
  const members = (options: OptionDomain): readonly string[] =>
    resolveOptionDomain(options, perConfigDomains).members;
  return byArm<readonly string[] | undefined>(
    {
      bool: () => BOOLEAN_MEMBERS,
      multiple: () => undefined,
      // A range lists its options only on a declared grid.
      range: ({ min, max, multipleOf }) =>
        multipleOf === undefined
          ? undefined
          : Array.from({ length: (max - min) / multipleOf + 1 }, (_, i) =>
              String(min + i * multipleOf),
            ),
      from: (d) => members(d.from),
      themes: (d) => members(d.themes),
    },
    domain,
  );
}

// How a control's domain reads in a message.
export function describeControlDomain(
  domain: ControlDomain,
  perConfigDomains: ReadonlyMap<string, ResolvedDomain>,
  listing: (members: readonly string[]) => string = oneOf,
): string {
  const listed = (options: OptionDomain): string =>
    listing(resolveOptionDomain(options, perConfigDomains).members);
  return byArm<string>(
    {
      bool: () => BOOLEAN_MEMBERS.join(" or "),
      multiple: (d) => d.multiple.description,
      range: (d) => `an integer from ${d.min} to ${d.max}`,
      from: (d) => listed(d.from),
      themes: (d) => listed(d.themes),
    },
    domain,
  );
}

// A placement setting's declaration as a control: a word list is an inline
// option domain, and the placement's theme ranges the placement themes.
export function controlDeclOf(decl: SettingDecl): ControlDecl {
  return { label: decl.label, domain: controlDomainOf(decl.domain) };
}

// [LAW:types-are-the-program] Total over SettingDecl's domain arms by
// narrowing alone, so a new arm is a compile error here, not a stepper minted
// over an undefined range.
function controlDomainOf(domain: SettingDecl["domain"]): ControlDomain {
  if (domain === "theme") return { themes: PLACEMENT_THEMES };
  if (domain === "bool") return domain;
  if (typeof domain === "string")
    return { multiple: IMPLIED_MEMBER_DOMAINS[domain] };
  return "min" in domain ? domain : { from: domain };
}

// The control, and the actions it writes `key` through — named `name` (and
// `name.down`/`name.up` for a stepper). `readVar` is the variable holding the
// value the bar renders with, which a stepper shows between its arrows and the
// theme picker names while open (an option picker reads its own through its
// action's key). `listKey` is the accordion a picker's list joins: the lists
// of one caller's controls share it, so one is open at a time.
//
// [LAW:single-enforcer] Nothing here declares a gate: every action is a `set`
// whose value source is the declared domain, and deriveActionValidators
// derives the key's gate from exactly that, so a click cannot write a value
// the setting may not hold.
export function settingControl(
  decl: ControlDecl,
  key: string,
  readVar: string,
  name: string,
  listKey: string,
  projections?: ReadonlyMap<string, string>,
): Affordance {
  const label = escapeTemplateLiteral(decl.label);
  // [LAW:single-enforcer] Every pick of the setting is built here, so this is
  // where each one names what it needs (the menu's ↺ names it beside the
  // reset it builds).
  const writes = (action: ActionDecl): ActionDecl =>
    decl.unavailable === undefined
      ? action
      : { ...action, unavailable: decl.unavailable };
  return byArm<Affordance>(
    {
      // The displays match BOOLEAN_MEMBERS position by position: ☑ is true.
      bool: () => ({
        kind: "inline",
        template: `{{ action "${name}" "☑ ${label}" "☐ ${label}" }}`,
        actions: { [name]: writes({ set: key, cycle: [...BOOLEAN_MEMBERS] }) },
        variables: {},
      }),
      multiple: (d) => {
        const { empty, inherit } = d.multiple;
        const ref: DisclosureRef = {
          variable: listKey,
          key: listKey,
          member: name,
        };
        const open = menuActionName(listKey, name);
        const actions: Record<string, ActionDecl> = {
          [open]: disclosureCycleAction(listKey, name),
          [name]: writes({ set: key, toggleMember: true }),
        };
        const box = (value: string, label: string) => {
          const pick = `${name}.${value}`;
          actions[pick] = writes({ set: key, to: value });
          return `{{ action "${pick}" $checks.${label} }}`;
        };
        const fixed = [
          ...(inherit ? [box(inherit.value, "follow")] : []),
          box(empty, "empty"),
        ];
        const parentRead = inherit
          ? (projections?.get(inherit.key) ?? inherit.key)
          : readVar;
        return {
          kind: "picker",
          template: `{{ action "${open}" "${label}" }}`,
          actions,
          variables: {
            [listKey]: disclosureStateVar(listKey, DISCLOSURE_CLOSED),
          },
          list: {
            ref,
            rows: [
              `{{ $checks := memberChecks "${name}" .${readVar} .${parentRead} }}` +
                fixed.join(" ") +
                `{{ range $checks.members }} {{ action "${name}" .label .name }}{{ end }}`,
            ],
          },
        };
      },
      from: (d) =>
        optionPicker(
          writes({ set: key, from: d.from }),
          name,
          listKey,
          (n) => ({
            template: `{{ carousel "${n.apply}" "${n.open}" "${label}" }}`,
            rows: [`{{ picker "${n.apply}" "${n.page}" false true true }}`],
          }),
        ),
      // The theme picker (design-docs/PROPOSAL-ui-pickers.md, "Theme
      // picker"): closed, the setting's label and the swatch of the theme in
      // force; open, that theme's name and swatch, over the row of swatches
      // and the two-row demo of the theme selected. The name loses its
      // styling and the swatch carries the colour. The name and the swatch
      // are one button (`[Theme [=]]`): each is a link to the same open.
      themes: (d) =>
        optionPicker(
          writes({ set: key, from: d.themes }),
          name,
          listKey,
          (n) => ({
            template: `{{ action "${n.open}" "${label}" .${readVar} }} {{ action "${n.open}" (swatch "${n.apply}") }}`,
            rows: [
              `{{ swatches "${n.apply}" "${n.page}" }}`,
              `{{ themePreview "${n.apply}" }}`,
            ],
          }),
        ),
      range: (d) => {
        const step = (by: number): ActionDecl =>
          writes({ set: key, min: d.min, max: d.max, by });
        return {
          kind: "inline",
          template:
            `{{ action "${name}.down" "◀" }} ` +
            `{{ "${label}" }} {{ .${readVar} }} ` +
            `{{ action "${name}.up" "▶" }}`,
          actions: {
            [`${name}.down`]: step(-d.step),
            [`${name}.up`]: step(d.step),
          },
          variables: {},
        };
      },
    },
    decl.domain,
  );
}

// The names a picker's templates bind: the action applying an option, the one
// opening the list (on the page holding the option in force), and the list's
// page cursor.
interface PickerNames {
  readonly apply: string;
  readonly open: string;
  readonly page: string;
}

// What a picker looks like: the control's own template, and the rows of the
// list it opens, first to last.
interface PickerFace {
  readonly template: string;
  readonly rows: readonly string[];
}

// [LAW:one-type-per-behavior] A choice among named options, whatever it looks
// like: an apply action over the domain, the list on `listKey` that the
// control opens, and the page cursor of that list. The list is a disclosure
// body on `listKey`, so the body's ✕ is its close and no row draws one of its
// own. Opening it shows the page holding the option in force. What the
// control and its rows SHOW is the face — `◀ label ▶` over a plain list of
// every option, "a regular menu, no carousel", or the theme picker — and only
// the face differs.
// [LAW:one-source-of-truth] The toggle and the page cursor are named as a
// shared-key `{{ menu }}` names its own (menu-keys.ts): the list IS a menu body
// on an accordion key, so one cursor per key is exact, and the cursor lives in
// the menu namespace, never under a setting's draft namespace.
function optionPicker(
  apply: ActionDecl,
  name: string,
  listKey: string,
  face: (names: PickerNames) => PickerFace,
): Affordance {
  const ref: DisclosureRef = { variable: listKey, key: listKey, member: name };
  const toggle = menuActionName(listKey, name);
  const open = `${name}.open`;
  const page = menuPageKey(listKey);
  const currentPage = `${page}.current`;
  const { template, rows } = face({ apply: name, open, page });
  return {
    kind: "picker",
    template,
    actions: {
      [name]: apply,
      [toggle]: disclosureCycleAction(listKey, name),
      [page]: { set: page, int: true },
      [currentPage]: { set: page, to: PAGE_HOLDING_CURRENT },
      [open]: { do: [toggle, currentPage] },
    },
    variables: {
      [listKey]: disclosureStateVar(listKey, DISCLOSURE_CLOSED),
      [page]: { kind: "state", key: page, default: FIRST_PAGE },
    },
    list: { ref, rows },
  };
}
