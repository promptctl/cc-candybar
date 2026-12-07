// [LAW:one-type-per-behavior] An option domain is a NAME → domain lookup,
// regardless of where the members come from. Before this module, "themes" /
// "endcaps" / "styles" were three special-cased branches wearing a closed
// TypeScript union (OptionSource) — a hardcoded list of legal domain NAMES
// with extra steps. There is exactly one domain concept: a `from` value is
// either an INLINE literal domain (an authored array — zero registration,
// zero engine edit) or the NAME of a domain resolved through this registry.
// Adding a new registry-backed domain is one `registerOptionDomain` call
// (data), never a new union member every consumer must re-match on.
//
// [LAW:no-shared-mutable-globals] `_GLOBAL_OPTION_DOMAINS` is shared mutable
// state with exactly one owner (this module) and one explicit API
// (registerOptionDomain / resolveOptionDomain / knownOptionDomainNames). It
// holds only domains whose members are legitimately PROCESS-lifetime static
// (themes, endcaps — module-init snapshots, same reasoning as
// template-engine/funcs.ts's THEMES_LIST/ENDCAPS_LIST caches). A domain whose
// members vary PER CONFIG (the merged `styles:` block — two daemon render-cache
// entries can hold different styles blocks for different configs
// simultaneously) can never live here; it is threaded explicitly as
// `perConfigDomains`, the same way `styleNames` already is.
//
// [LAW:one-source-of-truth] This is the ONE place a domain name resolves to
// the domain. render/action.ts (rendering options) and
// daemon/foundations/state-validators.ts (deriving the click gate) both call
// through here instead of each hand-rolling the themes/endcaps/styles branch —
// the rendered options and the derived gate cannot diverge because there is
// no second resolver.

import type { Palette, ColorAdjustment } from "@promptctl/rich-js";
import {
  listResolvablePaletteNames,
  placementThemeNames,
} from "../themes/policy.js";
import { NAMED_DOMAINS } from "./globals-fields.js";
import {
  paletteForThemeName,
  placementPalette,
  transposedPalette,
} from "../themes/palette-resolvers.js";
import { presetNames } from "./presets.js";

// [LAW:types-are-the-program] The authoring shape of a `set … from` value: a
// bare string names a domain (resolved through the registry or a per-config
// override); a non-empty array of strings IS the domain, inline, needing no
// name and no registration. Mirrors the `cycle` field's array shape — an
// author already knows this pattern.
export type OptionDomain = string | readonly string[];

export type OptionDomainResolver = () => readonly string[];

// [LAW:types-are-the-program] The one fact that makes a domain COLOUR-VALUED:
// the palette that picking a member would put in force. `themes` answers with
// the theme's own palette; `styles` answers with the render's base palette
// transposed by that style's ColorAdjustment. Every other domain (endcaps, presets,
// colour depths, an inline array, edit mode's addable segment names) has no answer,
// which is exactly the absence below.
//
// `render` is the render's two palettes. `basePalette` is the one the render's
// STYLE applies to — never a palette that has already been transposed: a style
// adapts a theme, so transposing an already-styled palette would paint an
// option in two styles at once (and double-pay OKLCH quantization). `palette`
// is the base under the style — what the bar is drawn in, and so what an
// option that follows the bar paints in. The render publishes both in its
// look (ActionRuntime) for exactly this reason.
export interface RenderPalettes {
  readonly basePalette: Palette;
  readonly palette: Palette;
}
export type OptionPalette = (option: string, render: RenderPalettes) => Palette;

// [LAW:one-source-of-truth] Resolving a domain yields the DOMAIN, not one facet
// of it. Members and "how a member paints itself" are two things the SAME
// registration knows, so they arrive together and cannot drift: a colour-valued
// domain that some consumer resolved as bare members would be a domain whose
// colour half exists for the gate but not the render.
//
// [LAW:dataflow-not-control-flow] `paletteOf`'s PRESENCE is the discriminator —
// the same move the segment type makes with an authored `bg?:`, not a new
// `coloured: true` flag beside a field that already says it.
export interface ResolvedDomain {
  readonly members: readonly string[];
  readonly paletteOf?: OptionPalette;
  readonly library?: DomainLibrary;
  readonly labelOf?: OptionLabel;
}

// What a list shows for a member, whose value is what a click writes. Absent,
// a member shows as itself.
export type OptionLabel = (option: string) => string;

// [LAW:types-are-the-program] Another thing a domain may know about itself:
// that its members are a CATALOGUE — each with a group it belongs to and a line
// saying what it is — so a picker can lay it out as a library (grouped pages,
// one described row per member) instead of a grid of bare names. `library`'s
// PRESENCE is the discriminator, exactly as `paletteOf`'s is: no flag beside a
// field that already says it. The groups are the domain's own, in the order
// they page; an entry names the one it stands under.
export interface LibraryGroup {
  readonly id: string;
  readonly label: string;
}
export interface LibraryEntry {
  readonly group: string;
  readonly description?: string;
  // [LAW:dataflow-not-control-flow] The variable a draw reads for why this
  // member cannot be picked in the session it draws for: "" when it can. A
  // member that cannot is still listed, with that reason in place of its
  // description and no click, so a reader learns what it needs.
  readonly unavailable?: string;
}
export interface DomainLibrary {
  readonly groups: readonly LibraryGroup[];
  readonly entry: (option: string) => LibraryEntry;
}

interface DomainEntry {
  readonly permanent: boolean;
  readonly resolve: OptionDomainResolver;
  readonly paletteOf?: OptionPalette;
  readonly library?: DomainLibrary;
  readonly labelOf?: OptionLabel;
}

const _GLOBAL_OPTION_DOMAINS = new Map<string, DomainEntry>();

function registerBuiltinDomain(
  name: string,
  resolve: OptionDomainResolver,
  facets: Pick<DomainEntry, "paletteOf" | "library" | "labelOf"> = {},
): void {
  _GLOBAL_OPTION_DOMAINS.set(name, { permanent: true, resolve, ...facets });
}

// [LAW:one-source-of-truth] "themes"/"endcaps" become ORDINARY registrations —
// the same registerOptionDomain any future caller uses — reading the same
// canonical lists the set-state validator and the `themes()`/`endcaps()`
// template bindings already consult (listResolvablePaletteNames/
// ENDCAPS_SHAPES). No special-cased branch remains anywhere downstream.
//
// A theme member paints itself through the ONE
// name -> Palette enforcer (palette-resolvers.ts, already memoized per name),
// the same one the render resolves its own base palette through — so an option
// cell and the bar it would produce cannot come from two constructions. The
// render's CURRENT style is deliberately not composed in: the cell shows the
// theme being chosen, and the style control beside it shows the style.
registerBuiltinDomain("themes", () => listResolvablePaletteNames(), {
  paletteOf: (option) => paletteForThemeName(option),
});
// [LAW:one-source-of-truth] What a placement's `theme` setting may hold —
// the bar's theme or any installed one — named so configure mode's picker
// and the click gate derive from the same members. An option paints in what
// the placement would render in: `bar` in the palette the bar is drawn in, a
// theme in its own, through the one `placementPalette` the walk uses.
export const PLACEMENT_THEMES = "placementThemes";
registerBuiltinDomain(PLACEMENT_THEMES, placementThemeNames, {
  paletteOf: (option, render) => placementPalette(option, render.palette),
});
// [LAW:one-source-of-truth] Every globals row that names its closed list of
// words (`endcaps`, `variations`, `shades`, `colorCompatibilities`) is a domain
// an author's `from:` may name — the exact list the loader validates the field
// against and the setting's control ranges, so a menu drawing from it can
// never enumerate a value the render would reject. None is colour-valued in
// the `paletteOf` sense: a variation chooses which of the palette's roles each
// row wears, a shade which of a role's own shades each cell wears, and neither
// puts another palette in force. A row that describes its members registers
// them as a catalogue, so its picker lays them out as the add-segment menu does.
for (const { name, members, library, labelOf } of NAMED_DOMAINS) {
  registerBuiltinDomain(name, () => members, { library, labelOf });
}

// [LAW:no-silent-failure] A built-in domain can never be re-claimed — a
// config or feature registering a custom domain named "themes" gets a loud
// load-time error, never a silent shadow of the real theme list. Registering
// returns a disposer (the same shape as a gate's register) so a caller with
// a bounded lifetime (a test, a future per-feature domain) can clean up.
export function registerOptionDomain(
  name: string,
  resolve: OptionDomainResolver,
  // A colour-valued registration says so here (see OptionPalette) — the same
  // channel the built-in `themes` uses, so a future domain over palettes needs
  // no new plumbing anywhere downstream.
  paletteOf?: OptionPalette,
): () => void {
  const existing = _GLOBAL_OPTION_DOMAINS.get(name);
  if (existing) {
    throw new Error(
      `registerOptionDomain: option domain "${name}" is already registered` +
        (existing.permanent
          ? " (a built-in domain — built-ins cannot be reclaimed)"
          : ""),
    );
  }
  _GLOBAL_OPTION_DOMAINS.set(name, { permanent: false, resolve, paletteOf });
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const entry = _GLOBAL_OPTION_DOMAINS.get(name);
    if (entry && !entry.permanent) _GLOBAL_OPTION_DOMAINS.delete(name);
  };
}

// [LAW:one-source-of-truth] THE single construction of a config's per-config
// domain overrides — the domains whose members are declared IN the config
// rather than in the registry above: "styles" (the merged `styles:` block) and
// "presets" (the merged `presets:` block). cross-ref.ts (checking a `from` name
// resolves), state-validators.ts (deriving the click gate), and dsl/render.ts
// (compiling render-time options) each need this map; before this function they
// each rebuilt it independently, three sites that could silently drift if a
// future per-config domain were added to only some of them.
//
// [LAW:locality-or-seam] The parameter is the CONFIG, structurally typed to the
// blocks read here — not one positional record per domain. Presets were the
// second per-config domain, and adding them under the old `(styles)` signature
// would have rippled a new argument through all three call sites; under this
// one, a third domain is a single line HERE and nothing else moves. Structural
// (rather than importing DslConfig) so this leaf module still never imports
// dsl-types.ts — that would cycle through dsl-types.ts -> action.ts ->
// option-domain.ts (type-only, but still a cycle this module stays clear of,
// per [LAW:one-way-deps]).
export function perConfigDomainsFor(config: {
  readonly styles: Readonly<Record<string, ColorAdjustment>>;
  readonly presets: Readonly<Record<string, unknown>>;
  readonly actions: Readonly<Record<string, unknown>>;
}): ReadonlyMap<string, ResolvedDomain> {
  return new Map([
    [
      "styles",
      {
        members: Object.keys(config.styles),
        // [LAW:one-source-of-truth] A style IS a ColorAdjustment, and the one
        // construction of an adapted palette is transposedPalette — the same
        // call drawDsl makes for the style actually in force. One
        // transposition of the BASE, never a second over an already-styled
        // palette (see OptionPalette).
        // [LAW:no-defensive-null-guards] The members above ARE this map's keys,
        // so a member always names a declared style.
        paletteOf: (option: string, render: RenderPalettes) =>
          transposedPalette(render.basePalette, config.styles[option]!),
      },
    ],
    // [LAW:one-source-of-truth] Not `Object.keys` — the floor is selectable
    // whether or not a config declares it, and presetNames is where that is
    // stated (once, for the gate and the render alike).
    ["presets", { members: presetNames(config.presets) }],
    // The regions a click can make hovered are the actions the config
    // declares, which the hover write's gate admits as its values.
    ["regions", { members: Object.keys(config.actions) }],
  ]);
}

// [LAW:one-source-of-truth] The full set of names `from` may legally name for
// THIS config: every globally-registered domain plus this config's per-config
// overrides (currently just "styles"). Used both to resolve a name and to spell
// out the legal set in an unknown-domain error.
export function knownOptionDomainNames(
  perConfigDomains: ReadonlyMap<string, ResolvedDomain>,
): readonly string[] {
  return [
    ...new Set([..._GLOBAL_OPTION_DOMAINS.keys(), ...perConfigDomains.keys()]),
  ];
}

// [LAW:dataflow-not-control-flow] One total resolution: an inline array IS
// its own domain (no lookup); a string is a NAME resolved first against this
// config's per-config overrides, then the global registry. A name matching
// neither is a genuine error — the loader's cross-ref pass already proved
// every `from` name resolves before this runs, so a miss here is a
// caller/wiring bug, not a config-authoring mistake.
export function resolveOptionDomain(
  from: OptionDomain,
  perConfigDomains: ReadonlyMap<string, ResolvedDomain>,
): ResolvedDomain {
  // An inline array is its own domain — a bare list of words, so it can never
  // be colour-valued, structurally rather than by a check.
  if (typeof from !== "string") return { members: from };
  const local = perConfigDomains.get(from);
  if (local) return local;
  const entry = _GLOBAL_OPTION_DOMAINS.get(from);
  if (entry) {
    return {
      members: entry.resolve(),
      paletteOf: entry.paletteOf,
      library: entry.library,
      labelOf: entry.labelOf,
    };
  }
  throw new Error(unknownOptionDomain(from, perConfigDomains));
}

// Whether a built-in domain is a catalogue (`library`): its members are
// chosen from their described rows, never stepped through blind, since a
// member may be one the session cannot pick.
export const isCatalogue = (name: string): boolean =>
  _GLOBAL_OPTION_DOMAINS.get(name)?.library !== undefined;

// [LAW:one-source-of-truth] The option domains brandon-menu-ia-q30.xuz
// renamed: old name → current name. The endcaps shapes' old domain name,
// `styles`, has no row — it names the styles now, so it still resolves and no
// load can tell which meaning an author intended. A Map, because an authored
// name is user data.
const RENAMED_OPTION_DOMAINS: ReadonlyMap<string, string> = new Map([
  ["looks", "styles"],
  ["progressions", "variations"],
]);

// [LAW:no-silent-failure] The one spelling of a name no domain answers to —
// the loader's refusal and the resolver's throw — so the rename pointer
// reaches every path that can meet a stale name.
export function unknownOptionDomain(
  from: string,
  perConfigDomains: ReadonlyMap<string, ResolvedDomain>,
): string {
  const renamed = RENAMED_OPTION_DOMAINS.get(from);
  const hint =
    renamed === undefined
      ? ""
      : ` — it was renamed "${renamed}"; write from: "${renamed}"`;
  return `unknown option domain "${from}"${hint} (have: ${knownOptionDomainNames(perConfigDomains).join(", ")})`;
}
