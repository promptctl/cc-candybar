// Memoized Palette construction over rich-js. cc-candybar moves theme
// NAMES and ColorAdjustment axes (data); rich-js owns every color value operation. Two
// memos live here: a theme name -> base palette, and a (palette, ColorAdjustment) ->
// transposed palette. They compose — the per-render base palette feeds the
// per-render style transposition.
//
// [LAW:no-shared-mutable-globals] Single owner: this module. Both are pure
// memos of pure rich-js functions, keyed by immutable inputs (resolved theme
// name; the palette object + the four ColorAdjustment axes). rich-js palettes are
// immutable, so a cached palette never goes stale. Key spaces are bounded by
// #themes and #themes × #declared styles (style axes bounded by the loaded
// configs' styles blocks) — both small. Shared on purpose: a theme's base
// palette and its gruvbox-under-`vivid` transposition are each computed once
// per process, not once per RenderCache entry or per render. Read/written only
// through the two functions below.

import type { FanSettings } from "./harmony-settings.js";
import { adjustPalette, getThemePalette } from "@promptctl/rich-js";
import type { ColorAdjustment, Palette } from "@promptctl/rich-js";
import { memoPerPalette } from "./palette-memo.js";
import {
  SHADES,
  variationFor,
  type ShadeName,
  type VariationName,
  type Wear,
} from "./decor.js";
import {
  FOLLOW_BAR,
  installedTheme,
  THEME_FLOOR,
  type Decided,
  type Selection,
  type SlotDomain,
  type SlotDomains,
  type StyleSet,
  EFFECT_SLOT_DOMAIN,
  styleSlotDomain,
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

// [LAW:one-source-of-truth] A placement's theme either follows the supplied
// bar palette or pins the installed theme. A named style supplies the raw bar
// base here before transposition. An inherited look supplies the styled bar.
export function placementPalette(theme: string, bar: Palette): Palette {
  return theme === FOLLOW_BAR ? bar : paletteForThemeName(theme);
}

// [LAW:one-source-of-truth] What a placement's `variation` and `shade`
// settings wear: the named entries, or nothing of its own where a setting
// follows the bar. The walk and the layout preview both read it, so a preview
// block wears what the placement draws.
export function placementWear(
  variation: VariationName | typeof FOLLOW_BAR,
  shade: ShadeName | typeof FOLLOW_BAR,
  knobs: () => FanSettings,
): Wear {
  return {
    ...(variation !== FOLLOW_BAR && {
      variation: variationFor(variation, knobs),
    }),
    ...(shade !== FOLLOW_BAR && { shade: SHADES[shade] }),
  };
}

/**
 * `base` transposed by a full ColorAdjustment — the adapted-palette constructor:
 * (base palette, key) → palette. The caller composes whatever axes it carries
 * (a style's four axes) into ONE key and this makes ONE adjustPalette call —
 * never chain two transpositions: chaining double-pays OKLCH quantization.
 *
 * [LAW:dataflow-not-control-flow] The key is data; the identity key flows
 * through adjustPalette's isIdentityKey fast-path (byte-exact, no
 * round-trip) — no branch here. rich-js hue-locks ANCHORED_ROOTS
 * (error/success/warning), so semantic meaning is preserved by construction —
 * no local exemption list to drift.
 *
 * [LAW:single-enforcer] The sole place a transposed palette is built — a
 * future style `roles` remap is additive at this one seam.
 * [LAW:one-source-of-truth] Memoised per palette object (`memoPerPalette`) and
 * every axis of the ColorAdjustment, so the memo answers what `adjustPalette` would
 * for exactly this input. Keyed by the palette's NAME, which transposition
 * keeps, a chained call was handed whichever answer for that name was cached
 * first.
 */
export function transposedPalette(
  base: Palette,
  key: ColorAdjustment,
): Palette {
  return TRANSPOSED(base, colorAdjustmentKey(key), () =>
    adjustPalette(base, key),
  );
}
// [LAW:one-source-of-truth] Style names sharing these axes use one palette
// adjustment, including when Deal compares the body looks they produce.
export const colorAdjustmentKey = (key: ColorAdjustment): string =>
  `${key.hueShift} ${key.chromaScale} ${key.lightnessScale} ${key.lightnessShift}`;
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

// One rung's contribution: the theme this name selects, or null when it names
// nothing installed — which is not a member, so the fold moves on.
// [LAW:single-enforcer] Membership is `installedTheme`'s; an installed name
// is then built, and one the registry lists but cannot build throws there.
function namedTheme(name: string): DecidedTheme | null {
  const installed = installedTheme(name);
  return installed === null
    ? null
    : { kind: "decided", name, value: paletteForThemeName(installed) };
}

// [LAW:one-source-of-truth] Every rule slot's domain in a config: the
// installed themes over the floor theme, the config's styles over its `none`,
// and the effect catalogue over no effect. The fold, the compile and a rule's
// result all read these, so a slot cannot admit a name in one and refuse it in
// another. The floor theme is built here, when a config asks, never at import,
// so a module's import never depends on the registry; a registry that cannot
// build it throws here, by name (`paletteForThemeName`).
export function slotDomainsOf(styles: StyleSet): SlotDomains {
  return {
    palette: themeSlotDomain(),
    style: styleSlotDomain(styles),
    effect: EFFECT_SLOT_DOMAIN,
  };
}

// The theme slot's domain: the installed themes over the floor theme.
export function themeSlotDomain(): SlotDomain<Palette> {
  return {
    named: namedTheme,
    floor: {
      kind: "decided",
      name: THEME_FLOOR,
      value: paletteForThemeName(THEME_FLOOR),
    },
    miss: (name) => `"${name}" names no installed theme`,
  };
}
