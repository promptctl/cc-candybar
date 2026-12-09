// [LAW:one-source-of-truth] Cast semantics live in var-system/types.ts.
// This module wraps them as FuncMap entries — it does not duplicate logic.
// [LAW:single-enforcer] The boundary gate (argTypes) lives at the engine
// dispatch site; the bodies here trust the runtime types they declared.

import path from "path-browserify";
import {
  sprigStrings,
  type FuncMap,
  type TemplateFunc,
} from "@promptctl/go-template-js";
import { RichText } from "@promptctl/rich-js";
import { isBarRoot } from "./scope.js";
import { ageUnitSeconds } from "../config/commit-age.js";
import { clippedMilliseconds, dateBoundary } from "../utils/instant.js";
import { spinnerText } from "../render/spinner.js";
import {
  formatInteger,
  type IntegerPresentation,
} from "../utils/integer-presentation.js";
import type { ClockFactory, Clock } from "./clock.js";
import {
  toNumber,
  toString,
  toBool,
  type VarValue,
} from "../var-system/types.js";
import {
  abbreviatePath,
  formatModelName,
  shortenModelName,
} from "../utils/formatters.js";
import {
  listResolvablePaletteNames,
  ENDCAPS_SHAPES,
} from "../themes/policy.js";
import { cascadeAt, parseCascadeStops } from "./cascade.js";
import { renderSparkline, parseSeries } from "./sparkline.js";
import { refuseSurplus } from "./optional-tail.js";

// [LAW:one-source-of-truth] Sprig decides what to trim. For native text the
// same surviving UTF-16 range selects the original paint and link targets.
export function stringFunctions(): FuncMap {
  const strings = sprigStrings();
  function trim(name: "trimPrefix" | "trimSuffix"): TemplateFunc {
    const original = strings[name]!;
    return {
      argTypes: ["string", "value"],
      arity: original.arity,
      fn: (affix: string, value: unknown) => {
        if (typeof value !== "string" && !(value instanceof RichText))
          throw new TypeError(`${name} expects a string or RichText`);
        const label = typeof value === "string" ? value : value.plain;
        const kept: string = Reflect.apply(original.fn, undefined, [
          affix,
          label,
        ]);
        if (typeof value === "string") return kept;
        if (kept.length === label.length) return value;
        return name === "trimPrefix"
          ? value.slice(label.length - kept.length)
          : value.slice(0, kept.length);
      },
    };
  }
  return {
    ...strings,
    trimPrefix: trim("trimPrefix"),
    trimSuffix: trim("trimSuffix"),
  };
}

// [LAW:one-source-of-truth] The DSL `themes()` and `endcaps()` bindings
// project the SAME canonical sources the set-state validator consults
// (listResolvablePaletteNames / ENDCAPS_SHAPES). A picker (or a config that
// `range`s over themes() to emit OSC-8 cells) iterates the allow-list the
// validator will enforce on the resulting click — the list and the gate cannot
// diverge because there is no second list.
//
// Module-init caching is correct by construction: rich-js THEMES is a
// static import (no dynamic palette registration at runtime) and
// ENDCAPS_SHAPES is a const array. The "reactivity" requirement from the
// ticket is satisfied vacuously — the lists never change during a
// daemon lifetime, so a cached snapshot IS the current truth.
const THEMES_LIST: readonly string[] = listResolvablePaletteNames();
const ENDCAPS_LIST: readonly string[] = [...ENDCAPS_SHAPES];

// [LAW:single-enforcer] Numeric validation lives at ONE boundary — the engine's
// `int`/`float` argType gate (@promptctl/go-template-js), which proves membership
// and normalizes the carrier to a JS `number` before the func body runs. `int`
// admits only safe integers, as a number or a bigint (rejecting fractionals and
// integers past 2^53 loudly at the gate);
// `float` admits any finite number. So a formatter wrapper receives a clean
// `number` and needs no bigint guard of its own — the prior `num()` helper was a
// second enforcer of what the gate now owns, removed when the formatters adopted
// int/float. [LAW:no-silent-failure] the gate's rejection is the loud failure on
// a precision-losing integer input; this is not weaker than the old runtime
// check, it is the same guarantee moved to the true boundary.

// cc-candybar-specific functions not already covered by sprig or Go builtins.
// The engine also includes sprigDefaults(), sprigStrings(), and sprigLists()
// which cover: default, trunc, lower, upper, replace, trim/trimPrefix/trimSuffix,
// split/join, contains/hasPrefix/hasSuffix, has.
// Go builtins cover: printf, eq/ne/lt/gt/le/ge, and/or/not.
export function ccCandybarFuncs(): FuncMap {
  return {
    isBarRoot: { fn: isBarRoot, argTypes: ["value"], arity: { kind: "exact" } },
    rendererSpinner: {
      fn: spinnerText,
      argTypes: [],
      arity: { kind: "exact" },
    },
    // Path operations absent from sprig in this package.
    basename: {
      fn: (s: string) => path.basename(s),
      argTypes: ["string"],
      arity: { kind: "exact" },
    },
    dirname: {
      fn: (s: string) => path.dirname(s),
      argTypes: ["string"],
      arity: { kind: "exact" },
    },

    // [LAW:decomposition] Fish-style path abbreviation — one thing: shorten
    // every segment but the leaf. Composes over the directory template's
    // already-collapsed output (`~`/project-relative), never duplicating that
    // logic. Impl in utils/formatters.ts, mirroring formatModelName's split.
    abbreviatePath: {
      fn: (s: string) => abbreviatePath(s),
      argTypes: ["string"],
      arity: { kind: "exact" },
    },

    // [LAW:single-enforcer] Type casts delegate to var-system/types.ts.
    // "value" argType: these funcs enforce their own constraints and emit
    // a useful TypeError on ambiguous input — no need for the engine gate
    // to pre-filter (it can't describe the partial-cast semantics anyway).
    // `int` truncates toward zero, as sprig's does: an `int` parameter refuses
    // a fractional at the gate, so this cast is how an author says "drop it".
    int: {
      fn: (v: VarValue) => Math.trunc(toNumber(v)),
      argTypes: ["value"],
      arity: { kind: "exact" },
    },
    string: {
      fn: (v: VarValue) => toString(v),
      argTypes: ["value"],
      arity: { kind: "exact" },
    },
    bool: {
      fn: (v: VarValue) => toBool(v),
      argTypes: ["value"],
      arity: { kind: "exact" },
    },

    // [LAW:single-enforcer] One URL-encoding function for click-verb URL
    // construction in templates. encodeURIComponent matches the legacy
    // src/segments/renderer.ts toolbar/tray renderers, so DSL-emitted
    // cc-candybar://verb/<value> URLs are byte-identical to legacy ones.
    // [LAW:types-are-the-program] Domain primitive surfaced by chunk-7/8
    // migration (vhi.3) — the proposal explicitly budgets "may add one or
    // two filters during migration." This is one of those.
    urlEncode: {
      fn: (s: string) => encodeURIComponent(s),
      argTypes: ["string"],
      arity: { kind: "exact" },
    },

    // [LAW:one-source-of-truth] themes() and styles() are zero-arg
    // projections of the daemon's canonical domain lists. A picker (or a
    // hand-authored `range`) expresses "options come from list Y" by
    // iterating these bindings; the same lists feed the set-state
    // validator's allow-list checks, so the rendered options are exactly
    // the values the next click will be allowed to write. No second
    // enumeration in user config.
    // [LAW:dataflow-not-control-flow] A range loop over a list IS the
    // option primitive — `{{ range themes }}…{{ end }}` produces one
    // rendered cell per allowed value. Adding a theme adds a cell;
    // removing a theme removes a cell; no template branch on "how many
    // themes are there."
    themes: {
      fn: () => THEMES_LIST,
      argTypes: [],
      arity: { kind: "exact" },
    },
    endcaps: {
      fn: () => ENDCAPS_LIST,
      argTypes: [],
      arity: { kind: "exact" },
    },

    // [LAW:effects-at-boundaries] Pure trend renderer: a numeric series (the
    // daemon-owned ring, projected through the payload as a delimited string)
    // becomes a unicode mini-graph. The series crosses the scalar var-system
    // seam as a string, so the FuncMap slot is "string"; `parseSeries` decodes
    // it and `renderSparkline` draws it — neither accumulates state. The
    // optional trailing "int" slot caps the glyph count to fit a cell: Go spells
    // an optional parameter as a variadic one, so the gate owns the minimum and
    // the body refuses a second cap. Returns a bare string;
    // the engine lifts it to RichText so the segment's fg/bg palette colors the
    // whole graph — no per-glyph color math here.
    sparkline: {
      fn: (series: string, width?: number, ...extra: number[]) => {
        refuseSurplus("sparkline", ["width"], extra);
        return renderSparkline(parseSeries(series), width);
      },
      argTypes: ["string", "int"],
      arity: { kind: "variadic" },
    },
    // A threshold cascade whose result is TEXT (brandon-template-funcs-jku): the
    // same `<value> <stops…>` shape `{{ ramp }}` takes, minus the easing, because
    // interpolating between two words is meaningless. It needs no palette — the
    // results are the author's own strings — so unlike `{{ gauge }}` it lives here
    // beside the sparkline rather than in render/segment-color.ts.
    //
    // Returns a bare string, which the engine lifts, so a cascade composes inside
    // any template position a word can occupy — including a `fg:`, where it
    // replaces the nested `if` chain that could not be read as a cascade at all.
    cascade: {
      fn: (value: number, ...stops: string[]) =>
        cascadeAt(value, parseCascadeStops(stops)),
      argTypes: ["float", "string"],
      arity: { kind: "variadic" },
    },
  };
}

// [LAW:one-source-of-truth] Domain value formatters. What remains after the
// formatting-as-data epic (bdi) are primitives with NO template-native
// expression — the bdi migration is complete. Do NOT migrate these to DSL
// helpers; each one is retained for a load-bearing reason:
//
//   minutesUntilReset, etaMinutes — return a NUMBER for
//     comparisons and arithmetic (`le (minutesUntilReset .x) 8`). A template
//     helper writes to output and cannot return a value, so a helper form
//     would duplicate the formula across every comparison site
//     [LAW:one-source-of-truth].
//
//   formatInteger — locale-aware grouping via toLocaleString(). A regex
//     helper would be locale-blind (always comma+3), a second divergent
//     producer [LAW:one-source-of-truth]. The daemon inherits shell LANG/LC_*
//     from the Rust spawner so grouping honors the user's locale at runtime.
//
//   round — Math.round (half-away-from-zero) consumed in `{{ round .pct }}%`
//     segments. shadows sprigMath's precision-aware round intentionally:
//     block/weekly/context need integer-rounding, not decimal rounding.
//
//   formatModelName / shortenModelName — regex parsing of external model IDs
//     (named capture groups, version assembly, variant stripping). Trust-
//     boundary normalization, not display policy. No regex primitive in DSL.
//
// The display-formatting families moved to DSL helpers in DEFAULT_DSL_CONFIG:
// cost/token/budget (bdi.3), duration/time-remaining (bdi.4).
//
// Below this much elapsed in a window, a linear projection from one early data
// point is noise — no ETA rather than a confidently-wrong number.
const MIN_PROJECTABLE_ELAPSED_MS = 5 * 60 * 1000;

// [LAW:effects-at-boundaries] Pure: minutes until a rate-limit window's use
// reaches 100%, extrapolated linearly from what it has used since it opened
// `windowMinutes` before `resetsAtSec`. -1 when it cannot be projected — too
// young, or no use yet — the absence the burnrate helpers read as "—"
// [LAW:no-silent-failure]: 0 minutes is a real answer (already at the cap).
export function etaMinutes(
  usedPercentage: number,
  resetsAtSec: number,
  windowMinutes: number,
  nowMs: number,
): number {
  const elapsedMs = windowMinutes * 60000 - (resetsAtSec * 1000 - nowMs);
  if (elapsedMs < MIN_PROJECTABLE_ELAPSED_MS || usedPercentage <= 0) return -1;
  const pctPerMs = usedPercentage / elapsedMs;
  return Math.max(0, Math.round((100 - usedPercentage) / pctPerMs / 60000));
}

// [LAW:single-enforcer] Stored instants read relative to now read "now" from
// the engine's one clock: this is a clock factory (template-engine/engine.ts),
// so the engine hands it the instant of the draw in progress and records its
// names among the clock functions, which a template calling one is a
// projection for. The payload stores instants (epoch seconds: a reset, a
// commit), so a frame drawn between two reads reads them against its own
// instant.
// [LAW:no-ambient-temporal-coupling] Numeric time projections tell the draw
// when the answer it actually read can change, on the same host clock as frames.
function clockValue(
  clock: Clock,
  read: (nowMs: number) => { value: number; untilMs: number },
): number {
  const frame = clock.frame();
  const { value, untilMs } = read(clippedMilliseconds(frame.time));
  frame.onValidity?.({
    validFrom: frame.time,
    validUntil: dateBoundary(untilMs),
  });
  return value;
}

export const relativeTimeFuncs: ClockFactory = (clock) => ({
  // Epoch-seconds → whole minutes until that instant, clamped at 0 for a past
  // expiry: round(max(0, epoch*1000 − now)/60000). Consumed by the
  // `formatResetCountdown` helper (block/weekly, which adds the minute in
  // progress) and the cacheTimer warmth countdown (numeric `le` thresholds,
  // 0 = cold).
  displayElapsedSeconds: {
    fn: (epochSeconds: number) =>
      clockValue(clock, (nowMs) => {
        if (epochSeconds <= 0) return { value: 0, untilMs: Infinity };
        const age = Math.floor(nowMs / 1000) - epochSeconds;
        if (age <= 0) return { value: 0, untilMs: (epochSeconds + 1) * 1000 };
        const unit = ageUnitSeconds(age);
        const displayed = Math.floor(age / unit) * unit;
        return {
          value: displayed,
          untilMs: (epochSeconds + displayed + unit) * 1000,
        };
      }),
    argTypes: ["int"],
    arity: { kind: "exact" },
  },
  elapsedSeconds: {
    fn: (epochSeconds: number) =>
      clockValue(clock, (nowMs) => {
        const second = Math.floor(nowMs / 1000);
        return { value: second - epochSeconds, untilMs: (second + 1) * 1000 };
      }),
    argTypes: ["int"],
    arity: { kind: "exact" },
  },
  minutesUntilReset: {
    fn: (epochSeconds: number) =>
      clockValue(clock, (nowMs) => {
        const reset = epochSeconds * 1000;
        const value = Math.round(Math.max(0, reset - nowMs) / 60000);
        // At exactly half a minute Math.round still chooses the larger value.
        return {
          value,
          untilMs: value === 0 ? Infinity : reset - (value - 0.5) * 60000 + 1,
        };
      }),
    // [LAW:types-are-the-program] An epoch is integer-valued; `int` rejects a
    // fractional or precision-losing carrier at the gate.
    argTypes: ["int"],
    arity: { kind: "exact" },
  },
  // `etaMinutes <used %> <resets at, epoch s> <window minutes>` — the bundled
  // `block.etaMinutes`/`weekly.etaMinutes` variables.
  etaMinutes: {
    fn: (used: number, resetsAt: number, windowMinutes: number) =>
      clockValue(clock, (nowMs) => {
        const value = etaMinutes(used, resetsAt, windowMinutes, nowMs);
        if (used <= 0) return { value, untilMs: Infinity };
        const start = resetsAt * 1000 - windowMinutes * 60000;
        if (value < 0)
          return { value, untilMs: start + MIN_PROJECTABLE_ELAPSED_MS };
        if (used >= 100) return { value, untilMs: Infinity };
        // Invert the half-minute boundary; the forward projection settles a
        // floating-point tie on the same millisecond as its next full draw.
        const crossing = Math.max(
          nowMs + 1,
          Math.ceil(start + ((value + 0.5) * 60000 * used) / (100 - used)),
        );
        const changed = (ms: number) =>
          etaMinutes(used, resetsAt, windowMinutes, ms) !== value;
        const untilMs =
          crossing - 1 > nowMs && changed(crossing - 1)
            ? crossing - 1
            : changed(crossing)
              ? crossing
              : crossing + 1;
        return { value, untilMs };
      }),
    argTypes: ["float", "int", "int"],
    arity: { kind: "exact" },
  },
});

export function formatterFuncs(numbers: IntegerPresentation): FuncMap {
  return {
    // ─── Locale-grouped integer (context's "50,000") ──────────────────
    // [LAW:one-source-of-truth] Group numbers using the host's locale. The
    // engine shares its formatter between all the templates it evaluates.
    formatInteger: {
      fn: (n: number) => formatInteger(n, numbers),
      // [LAW:types-are-the-program] Integer grouping is meaningful only for an
      // integer; `int` rejects a fractional/precision-losing carrier at the gate.
      argTypes: ["int"],
      arity: { kind: "exact" },
    },

    // ─── Numeric helper (block/weekly's Math.round of pct) ────────────
    // [LAW:one-source-of-truth] Math.round is a JS built-in shared between
    // legacy and DSL — no wrapper indirection makes sense for it. The
    // formatters.ts module documents domain-meaningful rules; rounding is
    // not domain-meaningful, so it stays here.
    round: {
      fn: (n: number) => Math.round(n),
      // [LAW:types-are-the-program] round takes a fractional value (e.g. a
      // percentage) → `float` admits any finite number.
      argTypes: ["float"],
      arity: { kind: "exact" },
    },

    // ─── Model-name normalizers (chunk-7 model dsl-pending → dsl-parity) ─
    // [LAW:one-source-of-truth] formatModelName / shortenModelName are regex-
    // based normalizers; the DSL function set has no regex primitive, so the
    // only honest way to express them is to wrap the canonical impls. The
    // model binding can then move from "echo display_name verbatim" (only
    // byte-parity for friendly names) to "echo normalized model name" (full
    // behavioral parity, including raw IDs like "claude-sonnet-4-6").
    formatModelName: {
      fn: (raw: string) => formatModelName(raw),
      argTypes: ["string"],
      arity: { kind: "exact" },
    },
    shortenModelName: {
      fn: (formatted: string) => shortenModelName(formatted),
      argTypes: ["string"],
      arity: { kind: "exact" },
    },
  };
}
