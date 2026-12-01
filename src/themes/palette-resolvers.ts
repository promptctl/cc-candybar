// Memoized Palette construction over rich-js. cc-candybar moves theme
// NAMES and ThemeKey axes (data); rich-js owns every color value operation. Two
// memos live here: a theme name -> base palette, and a (palette, ThemeKey) ->
// transposed palette. They compose — the per-render base palette feeds the
// per-render style transposition.
//
// [LAW:no-shared-mutable-globals] Single owner: this module. Both are pure
// memos of pure rich-js functions, keyed by immutable inputs (resolved theme
// name; the palette object + the four ThemeKey axes). rich-js palettes are
// immutable, so a cached palette never goes stale. Key spaces are bounded by
// #themes and #themes × #declared styles (style axes bounded by the loaded
// configs' styles blocks) — both small. Shared on purpose: a theme's base
// palette and its gruvbox-under-`vivid` transposition are each computed once
// per process, not once per RenderCache entry or per render. Read/written only
// through the two functions below.

import { transposePalette, getThemePalette } from "@promptctl/rich-js";
import type { ThemeKey, Palette } from "@promptctl/rich-js";
import { memoPerPalette } from "./palette-memo.js";
import {
  EFFECT_DOMAIN,
  FOLLOW_BAR,
  installedTheme,
  resolveSelection,
  retiredThemeNote,
  styleDomain,
  THEME_FLOOR,
  type Decided,
  type Folded,
  type Selection,
  type SelectionDomain,
  type SlotDomains,
} from "./policy.js";

const baseCache = new Map<string, Palette>();

/**
 * The Palette for a theme name. Memoized.
 *
 * [LAW:single-enforcer] The one place a theme name becomes a Palette —
 * the per-render base palette and every placement's pinned `theme` both flow
 * through here. Every name reaching it is installed (`installedTheme`), so one
 * that does not build is a theme the registry lists and cannot construct.
 * [LAW:no-defensive-null-guards] the throw is the loud failure for that broken
 * invariant, not a fallback.
 */
export function paletteForThemeName(name: string): Palette {
  const hit = baseCache.get(name);
  if (hit !== undefined) return hit;
  const palette = getThemePalette(name);
  if (palette === null) {
    throw new Error(
      `Palette "${name}" did not resolve in the theme registry — allowed ` +
        `names and the registry are inconsistent`,
    );
  }
  baseCache.set(name, palette);
  return palette;
}

// [LAW:one-source-of-truth] THE palette a placement renders in, from its
// `theme` setting: the bar's own palette (the render's theme under its style)
// when it follows the bar, else the named theme — a pin, which ignores the
// bar's theme and style alike. The render's walk and the placement-theme
// picker's option cells both read it, so an option paints what picking it
// would draw.
export function placementPalette(theme: string, bar: Palette): Palette {
  return theme === FOLLOW_BAR ? bar : paletteForThemeName(theme);
}

/**
 * `base` transposed by a full ThemeKey — the adapted-palette constructor:
 * (base palette, key) → palette. The caller composes whatever axes it carries
 * (a style's four axes) into ONE key and this makes ONE transposePalette call —
 * never chain two transpositions: chaining double-pays OKLCH quantization.
 *
 * [LAW:dataflow-not-control-flow] The key is data; the identity key flows
 * through transposePalette's isIdentityKey fast-path (byte-exact, no
 * round-trip) — no branch here. rich-js hue-locks ANCHORED_ROOTS
 * (error/success/warning), so semantic meaning is preserved by construction —
 * no local exemption list to drift.
 *
 * [LAW:single-enforcer] The sole place a transposed palette is built — a
 * future style `roles` remap is additive at this one seam.
 * [LAW:one-source-of-truth] Memoised per palette object (`memoPerPalette`) and
 * every axis of the ThemeKey, so the memo answers what `transposePalette` would
 * for exactly this input. Keyed by the palette's NAME, which transposition
 * keeps, a chained call was handed whichever answer for that name was cached
 * first.
 */
export function transposedPalette(base: Palette, key: ThemeKey): Palette {
  return TRANSPOSED(
    base,
    `${key.hueShift} ${key.chromaScale} ${key.lightnessScale} ${key.lightnessShift}`,
    () => transposePalette(base, key),
  );
}
const TRANSPOSED = memoPerPalette<Palette>();

// ─── The theme as a name-or-rule selection (brandon-themes-dzl) ──────────────

// The theme instances of `Selection`/`Decided`. A theme's `value` is the base
// Palette the name denotes — carried beside the name because ONE lookup produced
// both, so a label and the palette the bar wears cannot disagree
// [LAW:one-source-of-truth]. This is also what lets `drawDsl` take no
// `basePalette` argument: a palette handed in beside a name would be a second
// clock, free to say gruvbox while the label said nord.
export type ThemeSelection = Selection<Palette>;
export type DecidedTheme = Decided<Palette>;

// [LAW:single-enforcer] THE theme domain: every installed theme by name, over
// one palette this package ships. Membership is `installedTheme`'s; an
// installed name is then built, and one the registry lists but cannot build
// throws there, the floor included. Built on first ask — never at import, so a
// module's import never depends on the registry.
let themes: SelectionDomain<Palette> | undefined;
export function themeDomain(): SelectionDomain<Palette> {
  return (themes ??= {
    named: (name) => {
      const installed = installedTheme(name);
      return installed === null
        ? null
        : { kind: "decided", name, value: paletteForThemeName(installed) };
    },
    floor: {
      kind: "decided",
      name: THEME_FLOOR,
      value: paletteForThemeName(THEME_FLOOR),
    },
    refusal: (name) =>
      `"${name}" names no installed theme${retiredThemeNote(name)}`,
  });
}

// [LAW:one-source-of-truth] Each rule slot's domain under one config's declared
// styles: what a compile hands its views, so the name a rule wrote is read by
// the same domain the fold above it reads a pick by.
export function slotDomains(
  declaredStyles: Readonly<Record<string, ThemeKey>>,
): SlotDomains {
  return {
    palette: themeDomain(),
    style: styleDomain(declaredStyles),
    effect: EFFECT_DOMAIN,
  };
}

// The theme a render should use, as far as it can be known before the render
// runs [LAW:one-type-per-behavior] — `resolveSelection` over the theme domain.
// Reaching the floor here reports nothing, because no name failed to resolve:
// it is the ordinary "nothing was declared" answer.
export function resolveThemeSelection(
  stagedPalette: string | undefined,
  sessionTheme: string | null,
  globalsPalette: string | undefined,
): Folded<ThemeSelection> {
  return resolveSelection(
    stagedPalette,
    sessionTheme,
    globalsPalette,
    themeDomain(),
  );
}
