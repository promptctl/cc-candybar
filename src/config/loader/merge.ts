// [LAW:one-source-of-truth] The single point that merges a raw user config
// onto a default DslConfig to fill missing keys. A user file declares only
// what differs; the cascade here (shallow-merge globals, by-name merge
// variables/actions/…, by-name THEN by-field merge of segments and presets,
// by-name merge of root's rows) is the one place "absent means inherit" is
// decided. This file changes when the merge semantics change.
//
// [LAW:one-way-deps] `dflt` is a required parameter — this module is generic
// merge machinery and does not know about DEFAULT_DSL_CONFIG, the specific
// bundled instance built ON TOP of it (default-dsl-config.ts imports this
// function to synthesize itself). A default param pointing back at
// DEFAULT_DSL_CONFIG would make this generic module depend on its own
// specific consumer, a cycle. Callers who want "the bundled default" import
// DEFAULT_DSL_CONFIG from default-dsl-config.ts and pass it explicitly.

import {
  type DslConfig,
  resolveSegments,
  type PresetDecl,
  type RawDslConfig,
  type UnresolvedSegmentDecl,
} from "../dsl-types.js";
import { EMPTY_ROWS, mergeRoot } from "../root.js";
import { PAYLOAD_INPUTS } from "../payload-inputs.js";
import { NO_ADDRESSED, settleAddressed } from "./addressed.js";

/**
 * Merge a RawDslConfig on top of a default DslConfig. Pure function.
 *
 *   globals    : shallow merge per field (user wins per-field)
 *   variables  : merge by name (user wins per-name)
 *   segments   : merge by name, then by FIELD within a name (a user's
 *                declaration under a bundled name is a delta over it), and
 *                `settings` by setting name within that
 *   presets    : merge by name, then by field, the same overlay
 *   themeDefaults : merge by theme name, then by field, the same overlay
 *   root       : merge by row name (user wins per-name) when the user wrote a
 *                `{ rows }` map; a whole tree replaces the default's rows
 *                (root.ts's mergeRoot — the one fold presets reuse); absent
 *                → the empty rows map, the merge's identity.
 *                [LAW:one-source-of-truth] `layout:` is rejected at parse time
 *                as an unknown top-level key, so only `root`
 *                ever reaches this function.
 */
export function mergeWithDefault(
  raw: RawDslConfig,
  dflt: DslConfig,
): DslConfig {
  // [LAW:single-enforcer] Per-segment settings held by address settle into
  // the merged trees here, where every other "absent means inherit" is
  // decided (addressed.ts holds the precedence).
  return settleAddressed(
    merged(raw, dflt),
    dflt.placements,
    raw.placements ?? NO_ADDRESSED,
  );
}

function merged(
  raw: RawDslConfig,
  dflt: DslConfig,
): Omit<DslConfig, "placements"> {
  return {
    globals: { ...dflt.globals, ...(raw.globals ?? {}) },
    // [LAW:single-enforcer] The daemon's payload inputs have the last word
    // over every base and every layer, so no config reads another value.
    variables: {
      ...dflt.variables,
      ...(raw.variables ?? {}),
      ...PAYLOAD_INPUTS,
    },
    segments: resolveSegments(
      overlayByName(
        dflt.segments,
        segmentDeltas(dflt.segments, raw.segments ?? {}),
      ),
    ),
    root: mergeRoot(raw.root ?? EMPTY_ROWS, dflt.root),
    // [LAW:one-source-of-truth] actions merge by name, same cascade — a user
    // declares only the actions that differ from the bundled default (which
    // ships none).
    actions: { ...dflt.actions, ...(raw.actions ?? {}) },
    // [LAW:one-source-of-truth] styles merge by name, same cascade — a user
    // overrides one adaptation by re-declaring its name; the default's floor
    // survives every merge, as its type (StyleSet) says.
    styles: { ...dflt.styles, ...(raw.styles ?? {}) },
    // [LAW:one-source-of-truth] presets merge by name then by field, the
    // segments overlay — a user retunes one arrangement's root without
    // restating its globals; the bundled stdlib (incl. the "default"
    // empty-fragment floor effectivePresetName collapses to) survives every
    // merge by construction, exactly as styles' "none" does.
    presets: overlayByName(
      dflt.presets,
      presetDeltas(dflt.presets, raw.presets ?? {}),
    ),
    // [LAW:one-source-of-truth] themeDefaults merge by theme name then by
    // field, the presets overlay — a file setting one theme's shade keeps the
    // variation and style the bundled entry for that theme carries.
    themeDefaults: overlayByName(dflt.themeDefaults, raw.themeDefaults ?? {}),
    // [LAW:one-source-of-truth] helpers merge by name, same cascade — a user
    // overrides one formatter helper by re-declaring its name; the rest inherit
    // from the bundled default.
    helpers: { ...dflt.helpers, ...(raw.helpers ?? {}) },
  };
}

// A segment's `settings` is a by-name block like `variables`: a file adding
// one setting to a bundled segment says nothing about the settings it
// inherits, which the bundled templates go on reading. Laid over the base's
// before the overlay replaces the member's `settings` field whole — the
// preset `globals` fold below, over a different field.
//
// [LAW:one-source-of-truth] `partials` gets the identical treatment, for the
// identical reason: a delta that retunes one partial of a multi-partial
// bundled segment must not silently drop the base's other partials — its
// own `template` (inherited, untouched by this delta) may still dispatch to
// them by name, and a whole-field replace would blank that dispatch with no
// diagnostic (candybar-templates-zh8b.53s).
function segmentDeltas(
  base: Readonly<Record<string, UnresolvedSegmentDecl>>,
  over: Readonly<Record<string, Partial<UnresolvedSegmentDecl>>>,
): Readonly<Record<string, Partial<UnresolvedSegmentDecl>>> {
  const byName = (
    name: string,
    field: "settings" | "partials",
    delta: Partial<UnresolvedSegmentDecl>,
  ): Partial<UnresolvedSegmentDecl> =>
    delta[field] === undefined
      ? delta
      : { ...delta, [field]: { ...base[name]?.[field], ...delta[field] } };
  return Object.fromEntries(
    Object.entries(over).map(([name, delta]) => [
      name,
      byName(name, "partials", byName(name, "settings", delta)),
    ]),
  );
}

// A preset's own `globals` is a globals fragment, so it merges FIELD by field
// like every other one: a file retuning `presets.compact.globals.padding` —
// what `💾 save` writes for a field the active preset authors
// (src/renderer/setting-drafts.ts) — says nothing about the fragment's other
// fields. The delta's fragment is laid over the base's before the overlay
// replaces the member's `globals` field whole.
function presetDeltas(
  base: Readonly<Record<string, PresetDecl>>,
  over: Readonly<Record<string, PresetDecl>>,
): Readonly<Record<string, PresetDecl>> {
  return Object.fromEntries(
    Object.entries(over).map(([name, delta]) => [
      name,
      {
        ...delta,
        ...(delta.globals && {
          globals: { ...base[name]?.globals, ...delta.globals },
        }),
        ...(delta.fixedPlacements && {
          fixedPlacements: overlayByName(
            base[name]?.fixedPlacements ?? {},
            delta.fixedPlacements,
          ),
        }),
      },
    ]),
  );
}

// [LAW:single-enforcer] The by-name overlay whose members merge FIELD by
// field. A member under a base name is a DELTA the parse already stamped —
// a segment may omit its template exactly when the base declares the name
// (loader/segments.ts) — so laying it over the base member is the whole of
// "inherit what the delta does not say", and a member under a new name
// spreads over nothing: the declaration itself. The cast reads that stamp;
// nothing here re-checks it.
function overlayByName<T extends object>(
  base: Readonly<Record<string, T>>,
  over: Readonly<Record<string, Partial<T>>>,
): Readonly<Record<string, T>> {
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(over).map(([name, delta]) => [
        name,
        { ...base[name], ...delta },
      ]),
    ),
  } as Record<string, T>;
}
