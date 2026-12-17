import type { Drawing, Lane } from "../config/lanes.js";
import { sample } from "../render/choreography.js";
import type { Frame } from "../render/frame.js";
import {
  hasLabel,
  glyphPicture,
  scrambleIn,
  typeIn,
  type GlyphAnimation,
} from "../render/glyph-motion.js";
import type { Picture } from "../render/picture.js";
import { changingSections } from "../render/sections.js";
import type { Readings, Tick } from "../utils/instant.js";

const EMPTY: Picture<"cells"> = { units: "cells", lines: [] };

type TerminalLane = Exclude<Lane, "window">;
const animations: Record<TerminalLane, GlyphAnimation> = {
  statusline: scrambleIn,
  pane: typeIn,
};

// [LAW:types-are-the-program] Only a bound entrance can play. Only a
// playing entrance owns a clock. A spent admission keeps neither.
type Entrance = {
  readonly lane: TerminalLane;
  readonly animation: GlyphAnimation;
} & (
  | { readonly kind: "ready"; readonly seed: number }
  | {
      readonly kind: "playing";
      readonly start: Tick;
      readonly assembly: ReturnType<GlyphAnimation["schedule"]>;
    }
);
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
  return {
    kind: "ready",
    seed: startup.seed,
    lane,
    animation: animations[lane],
  };
}

export type StartupView = "visible" | "passive" | "covered" | "disabled";

// Polls, hidden feeds and the independently presented window leave a
// terminal's first visible frame to its subscriber.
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
): StartupDraw {
  if (
    startup.kind === "finished" ||
    startup.kind === "admitted" ||
    view === "passive"
  )
    return { frame };
  if (view === "disabled") return finish(startup, frame, view);
  if (view === "covered")
    return startup.kind === "playing"
      ? finish(startup, frame, "interrupted")
      : { frame };

  const { lane, animation } = startup;
  const scene = glyphPicture(frame, animation.glyphs);
  const { incoming } = changingSections(EMPTY, scene.picture, "all");
  const labels = incoming.filter(hasLabel);
  // [LAW:no-ambient-temporal-coupling] A pending empty fit has no labels to
  // assemble. Let the ordinary data wake bring the first paint into view.
  if (startup.kind === "ready" && labels.length === 0)
    return frame.pending.length ? { frame } : finish(startup, frame, "empty");
  const playing =
    startup.kind === "playing"
      ? startup
      : {
          kind: "playing" as const,
          start: readings.tick,
          lane,
          animation,
          assembly: animation.schedule(labels, startup.seed),
        };
  const elapsed = (readings.tick - playing.start) * 1000;
  const { solids } = sample(playing.assembly(labels), elapsed);
  // [LAW:single-enforcer] The sampler decides when the last solid settles.
  // Only a moving sample replaces the underlying bar's frame deadline.
  if (!solids.some((solid) => solid.phase === "moving"))
    return finish(startup, frame, "settled");
  return {
    frame: {
      ...scene.paint(solids, "keep"),
      motion: "moves",
      nextChange: readings.at,
    },
    change:
      startup.kind === "ready"
        ? { from: startup, next: playing, event: "started" }
        : undefined,
  };
}
