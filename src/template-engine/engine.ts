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
  sprigDefaults,
  sprigLists,
  sprigMath,
  sprigConversions,
  sprigFlow,
  sprigDicts,
} from "@promptctl/go-template-js";
import {
  RichText,
  type ColorDepth,
  type Timeline,
  type ValidityInterval,
} from "@promptctl/rich-js";
import { _getGlobalState } from "mobx";
import {
  withAnimation,
  ensureContrastFunc,
  richTextFuncs,
  type DrawnAt,
  type TemplateFrame,
} from "@promptctl/rich-js/template-bindings";
import {
  ccCandybarFuncs,
  formatterFuncs,
  relativeTimeFuncs,
  stringFunctions,
} from "./funcs.js";
import type { Clock } from "./clock.js";
import { clockText, DATE_CLOCK_FUNCTIONS, dateFunctions } from "./datetime.js";
import { dateOf, isDateInstant, type Instant } from "../utils/instant.js";
import { inputText } from "./input-text.js";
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
  readonly at: Instant;
  readonly timeline: Timeline;
  readonly frame: TemplateFrame;
  readonly reads: ClockReads;
}

// The validity of everything the active template actually consumed. A raw
// Date is exact only at its own instant. A session animation also depends on
// the timeline that mapped its interval into host time.
export interface ClockReads {
  validFrom: number;
  validUntil: number;
  instant?: Instant;
  requiresDate?: true;
  timeline?: Timeline;
}
const forever = (): ClockReads => ({
  validFrom: -Infinity,
  validUntil: Infinity,
});
// Where a draw's clock reads land: the draw's own reads, or the innermost
// timed answer's within it. `derivation` is the MobX derivation allowed to
// read the clock into them; the draw's own is none.
interface Collector {
  readonly reads: ClockReads;
  readonly derivation: unknown;
}

// The draw in progress and its innermost collector, or none between draws.
interface ClockContext {
  readonly drawing: Drawing;
  readonly collector: Collector;
}
let context: ClockContext | null = null;

// A projected variable executes inside its caller's derivation. An
// intervening ordinary computed has its own identity and may never read the
// clock. [LAW:single-enforcer] This is the only MobX tracking-state read.
const tracking = (): unknown => _getGlobalState().trackingDerivation;

export function timedAnswer<T>(evaluate: () => T): {
  value: T;
  reads: ClockReads;
} {
  const outer = drawInProgress("timed answer");
  const reads = forever();
  context = { ...outer, collector: { reads, derivation: tracking() } };
  try {
    return { value: evaluate(), reads };
  } finally {
    context = outer;
  }
}

function hear(into: ClockReads, mark: ValidityInterval): void {
  into.validFrom = Math.max(into.validFrom, mark.validFrom);
  into.validUntil = Math.min(into.validUntil, mark.validUntil);
}

// Replay a cached child's observations into the parent that actually read it,
// within the draw that reads it.
export function hearClockReads(reads: ClockReads): void {
  const into = drawInProgress("cached clock reads").collector.reads;
  hear(into, reads);
  if (reads.instant !== undefined) into.instant = reads.instant;
  if (reads.requiresDate) into.requiresDate = true;
  if (reads.timeline) into.timeline = reads.timeline;
}

export function validClockReads(
  reads: ClockReads,
  at: Instant,
  timeline: Timeline,
): boolean {
  const old = reads.timeline;
  return (
    (reads.instant === undefined || reads.instant === at) &&
    (!reads.requiresDate || isDateInstant(at)) &&
    at >= reads.validFrom &&
    at < reads.validUntil &&
    (!old ||
      (timeline.playing === old.playing &&
        timeline.time === old.time &&
        timeline.rate === old.rate &&
        (!old.playing || (timeline.playing && timeline.origin === old.origin))))
  );
}

// A draw's bound clock: released when the draw ends, and asked, once its walk
// is done, the soonest moment a hold told to it ends — Infinity when none was.
export interface BoundClock extends Disposable {
  heard(): number;
  validAt(at: Instant): boolean;
}

// [LAW:no-ambient-temporal-coupling] The instant and the session's animation
// timeline of the draw about to walk, for exactly as long as the returned
// handle is held. Draws do not nest: a second bind while one is held would hand
// the inner draw's instant to the outer's remaining reads, so it is refused.
// [LAW:one-source-of-truth] Emitted fragments carry their validity on the
// cells. A template decision can affect output without emitting a fragment,
// so the draw also collects the validity intervals reported by those decisions.
export function bindClock(at: Instant, timeline: Timeline): BoundClock {
  if (context !== null) {
    throw new Error("a draw is already in progress: draws do not nest");
  }
  const bound: Drawing = {
    at,
    timeline,
    frame: {
      time: at,
      onValidity: (interval) => {
        hear(drawInProgress("validity").collector.reads, interval);
      },
    },
    reads: forever(),
  };
  const own: ClockContext = {
    drawing: bound,
    collector: { reads: bound.reads, derivation: null },
  };
  context = own;
  return {
    heard: () => bound.reads.instant ?? bound.reads.validUntil,
    validAt: (next) => validClockReads(bound.reads, next, timeline),
    // [LAW:no-silent-failure] A draw ends only from its own scope, with no
    // timed answer open inside it.
    [disposeSymbol]: () => {
      if (context !== own)
        throw new Error("a draw ended inside a timed answer or another draw");
      context = null;
    },
  };
}

// A menu control can read a timed selection indirectly through a built-in
// such as picker. Its own part tracks the observable selection. A nested
// source-key computed has a different MobX identity and cannot subscribe.
let drawInputReader: unknown;
export function withDrawInputs<T>(read: () => T): T {
  const previous = drawInputReader;
  drawInputReader = tracking();
  try {
    return read();
  } finally {
    drawInputReader = previous;
  }
}

// An ordinary computed cannot schedule a new answer when its clock changes.
// Only the part collecting its own clock dependencies has that ability.
export function requireDrawInput(path: string): void {
  const derivation = tracking();
  if (
    derivation &&
    derivation !== context?.collector.derivation &&
    derivation !== drawInputReader
  )
    throw new Error(
      `draw input ${path} was read by a value that keeps its answer; a source cache key must read stored inputs`,
    );
}

function drawInProgress(read: string): ClockContext {
  if (context === null) {
    throw new Error(`the clock was read outside a draw (${read})`);
  }
  return context;
}

// A read of the clock itself: only the derivation collecting it may make one.
function clockRead(read: string): ClockContext {
  const derivation = tracking();
  if (derivation && derivation !== context?.collector.derivation) {
    throw new Error(
      `the clock was read by a value that keeps its answer (${read}): a template reaching a time variable or a clock function by a name it does not spell (index, get) is not known to read the instant — name it: {{ .clock }}`,
    );
  }
  return drawInProgress(read);
}

// [LAW:types-are-the-program] The one Clock. No module exports it: a function
// reads it only by being built by a ClockFactory the engine invokes, so a
// function passed in `extraFuncs` cannot capture a clock — none is in reach.
const CLOCK: Clock = {
  civilDate: () => {
    const { drawing: bound, collector } = clockRead("civil date");
    const { reads } = collector;
    const date = dateOf(bound.at);
    if (Number.isNaN(date.getTime())) reads.instant = bound.at;
    else reads.requiresDate = true;
    return date;
  },
  now: () => {
    const { drawing: bound, collector } = clockRead("now");
    collector.reads.instant = bound.at;
    return dateOf(bound.at);
  },
  frame: () => clockRead("frame").drawing.frame,
  timeline: () => {
    const { drawing: bound, collector } = clockRead("timeline");
    collector.reads.timeline = bound.timeline;
    return bound.timeline;
  },
};

// [LAW:single-enforcer] A configured time variable uses the same bound clock
// as a template and Sprig’s own formatter for its recorded civil region.
export function drawTimeVariable(
  layout: string,
  region: RegionalSettings,
): string {
  return clockText(layout, region.timeZone, CLOCK);
}

const textConfig: EngineConfig<RichText> = {
  // [LAW:one-source-of-truth] Capture composes the same styled ranges that
  // layout receives. String formatting and emptiness use their visible label.
  concat: (parts) => RichText.fromFragments(parts),
  fromString: inputText,
  toString: (rt) => (rt instanceof Date ? rt.toString() : rt.plain),
  // A bare document in a template (`{{ .doc }}` for `{{ .doc.field }}`)
  // prints as Go prints a map, instead of leaking the object into the
  // fragments as if it were text.
  isT: (v): v is RichText => v instanceof RichText,
};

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
      [PLUGIN_CONTEXT]: {
        fn: pluginContext,
        argTypes: ["value", "string"],
        arity: { kind: "exact" },
      },
      ...sprigDefaults(),
      ...stringFunctions(),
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
      ...dateFunctions(region.timeZone, CLOCK),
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
