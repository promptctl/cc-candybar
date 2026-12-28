import type { Lane, TerminalLane } from "../config/lanes.js";
import type { DrawnGlobals } from "../config/effective-globals.js";
import type { AnimationRenderer } from "../render/encodings.js";
import { frameDeadline } from "../render/frame-deadline.js";
import type { Frame } from "../render/frame.js";
import type { GlyphAnimation } from "../render/glyph-motion.js";
import { startupMotion } from "../render/animations.js";
import { fitEntrance } from "../render/glyph-frame.js";
import type { Readings, Tick } from "../utils/instant.js";

// [LAW:types-are-the-program] Only a bound entrance can play. Only a
// playing entrance owns a clock. A spent admission keeps neither.
export type GlyphClock =
  | { readonly kind: "ready"; readonly seed: number }
  | {
      readonly kind: "playing";
      readonly start: Tick;
      readonly animation: GlyphAnimation;
      readonly assembly: ReturnType<GlyphAnimation["schedule"]>;
    };
type Entrance =
  | ({ readonly lane: TerminalLane } & GlyphClock)
  | { readonly lane: "window"; readonly kind: "ready"; readonly seed: number };
export type Startup =
  | { readonly kind: "admitted"; readonly seed: number }
  | Entrance
  | { readonly kind: "finished" };

// [LAW:single-enforcer] Bind once at the first committed declaration.
// Changing renderers spends the admission even before a feed has opened.
export function selectStartup(startup: Startup, lane: Lane | null): Startup {
  if (startup.kind === "finished") return startup;
  if (startup.kind !== "admitted")
    return startup.lane === lane ? startup : { kind: "finished" };
  if (lane === null) return { kind: "finished" };
  return { kind: "ready", seed: startup.seed, lane };
}

// [LAW:types-are-the-program] A visible startup has exactly one motion.
export type StartupView =
  | GlyphAnimation
  | "assemble"
  | "passive"
  | "covered"
  | "disabled";

// The window starts its own clock on presentation. The terminal samples
// its lettering on the feed clock.
export function startupViewOf(
  renderer: AnimationRenderer | undefined,
  settings: Pick<DrawnGlobals, "transitions" | "startupAnimation">,
  covered: boolean,
): StartupView {
  if (renderer === "webkit") {
    if (!settings.transitions || settings.startupAnimation !== "auto")
      return "disabled";
    return covered ? "covered" : "assemble";
  }
  if (renderer !== "ansi") return "passive";
  const motion =
    settings.transitions && startupMotion(settings.startupAnimation);
  if (!motion) return "disabled";
  return covered ? "covered" : motion;
}

type StartupDecision =
  | "started"
  | "settled"
  | "empty"
  | "interrupted"
  | "disabled";

export type StartupEvent =
  | "admitted"
  | "other-renderer"
  | StartupDecision
  | `superseded:${StartupDecision}`;

export interface StartupChange {
  readonly from: Entrance;
  readonly next: Startup;
  readonly event: StartupDecision;
}

interface StartupDraw {
  readonly frame: Frame;
  readonly change?: StartupChange;
}

const finish = (
  from: Entrance,
  frame: Frame,
  event: StartupDecision,
): StartupDraw => ({
  frame,
  change: { from, next: { kind: "finished" }, event },
});

// [LAW:effects-at-boundaries] The caller supplies a view and both clock
// readings, and commits the returned state. Fitting a frame changes nothing.
export function drawStartup(
  startup: Startup,
  frame: Frame,
  view: StartupView,
  readings: Readings,
): StartupDraw {
  if (
    startup.kind === "finished" ||
    startup.kind === "admitted" ||
    view === "passive"
  )
    return { frame };
  if (view === "disabled") return finish(startup, frame, "disabled");
  if (view === "covered")
    return startup.kind === "playing"
      ? finish(startup, frame, "interrupted")
      : { frame };

  if (startup.lane === "window" || view === "assemble") {
    if (startup.lane !== "window" || view !== "assemble") return { frame };
    return frame.rows.some((row) => row.kind === "bar" && row.runs.length)
      ? finish(startup, frame, "started")
      : { frame };
  }
  const drawn = drawEntrance(view, startup, frame, readings, 1);
  if (typeof drawn.next === "string") return finish(startup, frame, drawn.next);
  return {
    frame: drawn.frame,
    change:
      drawn.next === startup
        ? undefined
        : {
            from: startup,
            next: { ...drawn.next, lane: startup.lane },
            event: "started",
          },
  };
}

// [LAW:composability] A fitted entrance can play on demand. Its caller
// owns admission and commits the clock only when the frame reaches the bar.
export function drawEntrance(
  choice: GlyphAnimation,
  clock: GlyphClock,
  frame: Frame,
  readings: Readings,
  rate: number,
): { frame: Frame; next: GlyphClock | "empty" | "settled" } {
  // [LAW:no-ambient-temporal-coupling] The first accepted frame binds
  // both paint and order. Later picks apply to the next event.
  const animation = clock.kind === "playing" ? clock.animation : choice;
  const fitted = fitEntrance(
    frame,
    animation,
    clock.kind === "playing" ? clock.assembly : clock.seed,
  );
  // [LAW:no-ambient-temporal-coupling] A pending empty fit has no labels to
  // assemble. Let the ordinary data wake bring the first paint into view.
  if (clock.kind === "ready" && fitted.plan.cues.length === 0)
    return { frame, next: frame.pending.length ? clock : "empty" };
  const playing =
    clock.kind === "playing"
      ? clock
      : {
          kind: "playing" as const,
          start: readings.tick,
          animation,
          assembly: fitted.assembly,
        };
  const elapsed = (readings.tick - playing.start) * 1000 * rate;
  const { frame: painted, nextSolid } = fitted.at(elapsed);
  if (nextSolid === Infinity) return { frame, next: "settled" };
  return {
    frame: {
      ...painted,
      motion: "moves",
      nextChange: frameDeadline(
        frame.nextChange,
        readings.at + (nextSolid - elapsed) / (1000 * rate),
      ),
    },
    next: playing,
  };
}
