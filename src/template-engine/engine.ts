// [LAW:one-source-of-truth] One Engine instance covers all segment template
// evaluation. Callers parse their template once (engine.parse(src)) and call
// template.evaluate(scope) per render — the expensive parse step is not
// repeated per render cycle.
//
// Function registry (closed set for cc-candybar):
//  • Go builtins (always registered by the engine): printf, print, println,
//    eq/ne/lt/gt/le/ge, and/or/not, len, index, slice, call.
//  • sprigDefaults: default, empty, coalesce, ternary, fromJson, toJson.
//  • sprigStrings: trunc, lower, upper, replace, trim/trimPrefix/trimSuffix,
//    split/join, contains, hasPrefix, hasSuffix, and more string utils.
//  • sprigLists: has (membership test: `has "v" $list`).
//  • sprigMath: add, sub, mul, div, mod, floor, ceil, round, min, max,
//    seq, until (round here is shadowed by formatterFuncs' Math.round below).
//  • sprigDatetime: now and ago read the engine's clock (a clock factory);
//    date, dateInZone, dateModify, toDate, duration, unixEpoch, … are
//    functions of their arguments alone.
//  • sprigConversions: atoi, int, int64, float64, toString, toStrings
//    (int here is shadowed by ccCandybarFuncs' var-system cast below).
//  • sprigDicts: dict, get, set, keys, values, pick, omit, hasKey, merge —
//    `dict` lets a helper take multiple named inputs through its one dot arg.
//  • richTextFuncs: fg, bg, bold, italic, link, style (painting) PLUS the
//    palette-free color math (darken, lighten, mix, contrastOn, readableOn,
//    shiftHue, scaleChroma, scaleLightness, shiftLightness) — all from rich-js.
//    Naming a THEME color (`{{ color "primary" }}`, `{{ ramp … }}` over palette
//    names) and asking for the current segment's background (`{{ bgOf }}`)
//    are segment-scoped, so they arrive through `extraFuncs` from the DSL
//    render layer, which is the only place that knows which segment is rendering.
//  • withAnimation: frames, stepped — the frame and the colour in progress
//    at the draw's animation clock (rich-js), and realtimeFrames/realtimeStepped
//    at its instant: clock factories.
//  • ccCandybarFuncs: basename, dirname, int, string, bool, urlEncode,
//    themes, endcaps, sparkline.
//  • relativeTimeFuncs: minutesUntilReset, etaMinutes — a clock factory.
//  • formatterFuncs: formatInteger, round, formatModelName, shortenModelName.
//    (The cost/token/
//    budget AND duration/time-remaining formatters moved to DSL helper templates
//    — see DEFAULT_DSL_CONFIG.helpers.)

import { PLUGIN_CONTEXT } from "../config/loader/plugin-scope.js";
import { pluginContext } from "./scope.js";
import { disposeSymbol } from "../utils/dispose-symbol.js";
import { type RegionalSettings } from "../utils/region.js";
import {
  createEngine,
  include,
  type EngineConfig,
  type Engine,
  type FuncMap,
  type TemplateFunc,
  sprigDefaults,
  sprigStrings,
  sprigLists,
  sprigMath,
  sprigConversions,
  sprigFlow,
  sprigDicts,
} from "@promptctl/go-template-js";
import { RichText, type ColorDepth, type Timeline } from "@promptctl/rich-js";
import { _isComputingDerivation } from "mobx";
import {
  withAnimation,
  ensureContrastFunc,
  richTextFuncs,
  type DrawnAt,
  type TemplateFrame,
} from "@promptctl/rich-js/template-bindings";
import { ccCandybarFuncs, formatterFuncs, relativeTimeFuncs } from "./funcs.js";
import type { Clock } from "./clock.js";
import { DATE_CLOCK_FUNCTIONS, dateFunctions } from "./datetime.js";
import { dateOf, type Instant } from "../utils/instant.js";
import {
  type DrawnStringLinks,
  fromStyledString,
  styledString,
} from "./styled-string.js";
import { authoredLinks } from "../render/link-style.js";

// [LAW:no-shared-mutable-globals] The draw in progress: the one record every
// clock function reads, owned here and written only by `bindClock`, which binds
// it for a draw's synchronous walk and unbinds it on every exit (`using`, a
// throw included). Process-wide because a draw is: JS draws one frame at a
// time, and both engines (a registry's and a compile's) read the frame being
// drawn. A read with no draw bound is a read outside any frame, and throws
// [LAW:no-silent-failure] — only a projection reads the clock, and only a draw
// evaluates one (brandon-unfiled-3248.8ro6, step 6).
interface Drawing {
  readonly links?: DrawnStringLinks;
  readonly at: Instant;
  readonly timeline: Timeline;
  readonly frame: TemplateFrame;
  // The soonest moment, on the host clock, at which a hold an animation
  // function told the frame ends.
  soonest: number;
}
let drawing: Drawing | null = null;

// A draw's bound clock: released when the draw ends, and asked, once its walk
// is done, the soonest moment a hold told to it ends — Infinity when none was.
export interface BoundClock extends Disposable {
  heard(): number;
}

// [LAW:no-ambient-temporal-coupling] The instant and the session's animation
// timeline of the draw about to walk, for exactly as long as the returned
// handle is held. Draws do not nest: a second bind while one is held would hand
// the inner draw's instant to the outer's remaining reads, so it is refused.
// [LAW:one-source-of-truth] Emitted fragments carry their validity on the
// cells. A template decision can affect output without emitting a fragment,
// so the draw also collects the validity intervals reported by those decisions.
export function bindClock(
  at: Instant,
  timeline: Timeline,
  links?: DrawnStringLinks,
): BoundClock {
  if (drawing !== null) {
    throw new Error("a draw is already in progress: draws do not nest");
  }
  const bound: Drawing = {
    links,
    at,
    timeline,
    frame: {
      time: at,
      onValidity: ({ validUntil }) => {
        bound.soonest = Math.min(bound.soonest, validUntil);
      },
    },
    soonest: Infinity,
  };
  drawing = bound;
  return {
    heard: () => bound.soonest,
    [disposeSymbol]: () => {
      drawing = null;
    },
  };
}

// [LAW:single-enforcer] Every projection ends in a read here, so this is
// where a value that keeps its answer is refused the instant: a computed or a
// reaction tracking when the clock is read would hold this draw's instant
// until something else it reads changes. The load's fold makes a projection of
// every template that names the instant (projections.ts); this catches one
// reaching it by a name it does not spell (`index . "clock"`).
// [LAW:single-enforcer] exception: MobX's `_isComputingDerivation` is reached
// here and nowhere else; it is true exactly while a derivation tracks.
function drawInProgress(read: string): Drawing {
  // A value that keeps its answer is refused first, drawn or not: its fix is
  // its template, whenever it is first read.
  if (_isComputingDerivation()) {
    throw new Error(
      `the clock was read by a value that keeps its answer (${read}): a template reaching a time variable or a clock function by a name it does not spell (index, get) is not known to read the instant — name it: {{ .clock }}`,
    );
  }
  if (drawing === null) {
    throw new Error(`the clock was read outside a draw (${read})`);
  }
  return drawing;
}

// [LAW:types-are-the-program] The one Clock. No module exports it: a function
// reads it only by being built by a ClockFactory the engine invokes, so a
// function passed in `extraFuncs` cannot capture a clock — none is in reach.
const CLOCK: Clock = {
  now: () => dateOf(drawInProgress("now").at),
  frame: () => drawInProgress("frame").frame,
  timeline: () => drawInProgress("timeline").timeline,
};

const textConfig: EngineConfig<RichText> = {
  fromString: (s) => fromStyledString(s, drawing?.links),
  toString: (rt) =>
    rt instanceof Date ? rt.toString() : styledString(rt, drawing?.links),
  // A bare document in a template (`{{ .doc }}` for `{{ .doc.field }}`)
  // prints as Go prints a map, instead of leaking the object into the
  // fragments as if it were text.
  isT: (v): v is RichText => v instanceof RichText,
};

// The author-facing toString asks for the visible label. Delegate Go values
// (including lists, maps and nil) to the evaluator's own formatting rules.
const formatValue =
  createEngine<RichText>(textConfig).compile("{{ toString . }}");
function visibleString(value: unknown): string {
  if (value instanceof RichText) return value.plain;
  if (typeof value === "string") return fromStyledString(value).plain;
  return formatValue(value)
    .map((part) => part.plain)
    .join("");
}

// Both function pairs mark values for the same engine hooks. Only their
// timeline differs: decoration runs at session speed, realtime at wall time.
const animation = withAnimation(textConfig, CLOCK.frame, {
  timeline: CLOCK.timeline,
});
const realtime = withAnimation(textConfig, CLOCK.frame);
function animationPair(
  config: EngineConfig<RichText>,
): Required<Pick<FuncMap, "frames" | "stepped">> {
  const { frames, stepped } = config.funcs ?? {};
  if (frames === undefined || stepped === undefined) {
    throw new Error("rich-js did not register frames and stepped");
  }
  return { frames, stepped };
}
const sessionPair = animationPair(animation);
const realtimePair = animationPair(realtime);
const clockFunctions = {
  ...sessionPair,
  realtimeFrames: realtimePair.frames,
  realtimeStepped: realtimePair.stepped,
  ...relativeTimeFuncs(CLOCK),
};
export const CLOCK_FUNCTIONS: ReadonlySet<string> = new Set([
  ...DATE_CLOCK_FUNCTIONS,
  ...Object.keys(clockFunctions),
]);

// [LAW:one-source-of-truth] The functions that read the drawn depth: rich-js's one DrawnAt-reading
// binding, registered from this table over richTextFuncs' own.
const DEPTH_BINDINGS = { readableOn: ensureContrastFunc } as const;

// [LAW:single-enforcer] fromString/toString are declared once here.
// richTextFuncs() provides the theme-independent vocabulary: painting, color
// math, attributes, links. It needs no configuration, so it is unconditional.
// [LAW:one-way-deps] `extraFuncs` is an INJECTED FuncMap (e.g. the action +
// picker feature funcs, built in render/action.ts + render/picker.ts). The
// generic engine never imports a specific feature — the caller hands it the capability
// as data, so the dependency runs caller → engine, never engine → feature.
// `drawnAt` is the depth `readableOn` floors text at: the registry's, derived
// from its view's colour setting (SourceRegistry.drawnAt). Required, so no engine floors at a
// depth nobody stated. It carries no terminal: the detached daemon cannot see
// the client's.
export function createCcCandybarEngine(opts: {
  readonly region: RegionalSettings;
  readonly drawnAt: () => ColorDepth;
  readonly extraFuncs?: FuncMap;
}): Engine<RichText> {
  const { drawnAt, extraFuncs, region } = opts;
  const depth = (): DrawnAt => ({ depth: drawnAt() });
  return createEngine<RichText>({
    ...textConfig,
    emitted: animation.emitted,
    decided: animation.decided,
    // [LAW:no-defensive-null-guards] missing fields must throw at the boundary,
    // not silently produce "<no value>". Callers (SourceRegistry, segments)
    // depend on MissingFieldError to drive varDefault / defaultEmptyValue.
    missingKey: "error",
    funcs: {
      include,
      toString: {
        fn: visibleString,
        argTypes: ["value"],
        arity: { kind: "exact" },
        returnType: "string",
      } satisfies TemplateFunc,
      [PLUGIN_CONTEXT]: {
        fn: pluginContext,
        argTypes: ["value", "string"],
        arity: { kind: "exact" },
      },
      ...sprigDefaults(),
      ...sprigStrings(),
      ...sprigLists(),
      ...sprigMath(),
      ...sprigConversions(),
      // `fail` is how a stand-in for a dropped plugin's helper says why.
      ...sprigFlow(),
      // [LAW:types-are-the-program] `dict` is the substrate primitive a helper
      // uses to receive more than one input through its single dot arg:
      // `{{ template "budgetStatus" (dict "cost" .x "budget" .y "warn" .z) }}`.
      // It makes a multi-input formatter's domain exactly {named scalars},
      // decoupled from any payload's nesting — no per-payload helper variant.
      ...sprigDicts(),
      ...dateFunctions(region.timeZone, CLOCK.now),
      ...authoredLinks(richTextFuncs(depth)),
      ...Object.fromEntries(
        Object.entries(DEPTH_BINDINGS).map(([name, bind]) => [
          name,
          bind(depth),
        ]),
      ),
      // [LAW:single-enforcer] Every function that reads the time, built over
      // the one Clock.
      ...clockFunctions,
      // Domain-specific overrides last (wins on collision with sprig aliases).
      // [LAW:one-source-of-truth] ccCandybarFuncs' `int` is the var-system cast
      // (toNumber over VarValue); it intentionally shadows sprigConversions' `int`
      // so a template's `int` keeps one meaning. Position is the override policy.
      ...ccCandybarFuncs(),
      // [LAW:one-source-of-truth] formatter funcs delegate to
      // src/utils/formatters.ts. The only sprig collision is `round`:
      // formatterFuncs' Math.round shadows sprigMath's precision-aware round,
      // registered last so the domain meaning wins (revisited by the bdi
      // cleanup ticket).
      ...formatterFuncs(region.integers),
      // [LAW:locality-or-seam] Injected feature funcs (the daemon's per-config
      // engine supplies the `action` + `picker` funcs; resolver-less compile-only
      // paths do not). Last so a feature can override on collision.
      ...(extraFuncs ?? {}),
    },
  });
}
