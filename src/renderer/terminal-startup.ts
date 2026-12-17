import type { Drawing, Lane, TerminalLane } from "../config/lanes.js";
import { sample } from "../render/choreography.js";
import type { Frame } from "../render/frame.js";
import { hasLabel, type GlyphAnimation } from "../render/glyph-motion.js";
import {
  AUTOMATIC,
  type StartupAnimation,
} from "../config/animation-settings.js";
import { entrances } from "../render/animation-examples.js";
import { glyphPicture } from "../render/glyph-frame.js";
import type { Picture } from "../render/picture.js";
import { changingSections } from "../render/sections.js";
import type { Readings, Tick } from "../utils/instant.js";

const EMPTY: Picture<"cells"> = { units: "cells", lines: [] };

type TerminalAnimations = Readonly<Record<TerminalLane, GlyphAnimation>>;
const DEFAULT_ANIMATIONS: TerminalAnimations = {
  statusline: entrances[AUTOMATIC.statusline].motion,
  pane: entrances[AUTOMATIC.pane].motion,
};

export function startupAnimations(
  choice: StartupAnimation,
): TerminalAnimations | null {
  if (choice === "off") return null;
  if (choice === "auto") return DEFAULT_ANIMATIONS;
  const { motion } = entrances[choice];
  return { statusline: motion, pane: motion };
}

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
type Entrance = { readonly lane: TerminalLane } & GlyphClock;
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
  if (lane === null || lane === "window") return { kind: "finished" };
  return { kind: "ready", seed: startup.seed, lane };
}

export type StartupView = "visible" | "passive" | "covered" | "disabled";

// [LAW:single-enforcer] Only a visible terminal feed can spend startup.
// The local window presents independently of the feed's receipts.
export function startupViewOf(
  drawing: Drawing,
  enabled: boolean,
  body: { readonly visible: boolean; readonly covered: boolean },
): StartupView {
  if (drawing.by === "request" || drawing.surface === "window" || !body.visible)
    return "passive";
  if (!enabled) return "disabled";
  return body.covered ? "covered" : "visible";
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
  animations: TerminalAnimations | null = DEFAULT_ANIMATIONS,
): StartupDraw {
  if (
    startup.kind === "finished" ||
    startup.kind === "admitted" ||
    view === "passive"
  )
    return { frame };
  if (view === "disabled" || !animations)
    return finish(startup, frame, "disabled");
  if (view === "covered")
    return startup.kind === "playing"
      ? finish(startup, frame, "interrupted")
      : { frame };

  const { lane } = startup;
  const drawn = drawEntrance(animations[lane], startup, frame, readings, 1);
  if (typeof drawn.next === "string") return finish(startup, frame, drawn.next);
  return {
    frame: drawn.frame,
    change:
      drawn.next === startup
        ? undefined
        : {
            from: startup,
            next: { ...drawn.next, lane },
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
  const scene = glyphPicture(frame, animation.glyphs);
  const { incoming } = changingSections(EMPTY, scene.picture, "all");
  const labels = incoming.filter(hasLabel);
  // [LAW:no-ambient-temporal-coupling] A pending empty fit has no labels to
  // assemble. Let the ordinary data wake bring the first paint into view.
  if (clock.kind === "ready" && labels.length === 0)
    return { frame, next: frame.pending.length ? clock : "empty" };
  const playing =
    clock.kind === "playing"
      ? clock
      : {
          kind: "playing" as const,
          start: readings.tick,
          animation,
          assembly: animation.schedule(labels, clock.seed),
        };
  const elapsed = (readings.tick - playing.start) * 1000 * rate;
  const { solids, nextSolid } = sample(playing.assembly(labels), elapsed);
  if (nextSolid === Infinity) return { frame, next: "settled" };
  return {
    frame: {
      ...scene.paint(solids, labels),
      motion: "moves",
      nextChange: Math.min(
        frame.nextChange,
        readings.at + (nextSolid - elapsed) / (1000 * rate),
      ),
    },
    next: playing,
  };
}
