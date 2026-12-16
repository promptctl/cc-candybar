import { assemble, sample } from "../render/choreography.js";
import type { Frame } from "../render/frame.js";
import { hasLabel, juicedPicture } from "../render/juiced-glyphs.js";
import type { Picture } from "../render/picture.js";
import { changingSections } from "../render/sections.js";
import type { Readings, Tick } from "../utils/instant.js";

const EMPTY: Picture<"cells"> = { units: "cells", lines: [] };

// [LAW:types-are-the-program] A live session's one admission starts with a
// seed, owns a clock only while playing, and leaves no schedule when finished.
export type Startup =
  | { readonly kind: "ready"; readonly seed: number }
  | {
      readonly kind: "playing";
      readonly start: Tick;
      readonly assembly: ReturnType<typeof assemble>;
    }
  | { readonly kind: "finished" };

export type StartupView = "juiced" | "unseen" | "disabled" | "other-renderer";
export type StartupEvent =
  | "started"
  | "settled"
  | "empty"
  | "interrupted"
  | "disabled"
  | "other-renderer";

interface StartupDraw {
  readonly frame: Frame;
  readonly next: Startup;
  readonly event?: StartupEvent;
}

const finish = (frame: Frame, event: StartupEvent): StartupDraw => ({
  frame,
  next: { kind: "finished" },
  event,
});

// [LAW:effects-at-boundaries] The caller supplies a view and both clock
// readings, and commits the returned state. Fitting a frame changes nothing.
export function drawStartup(
  startup: Startup,
  frame: Frame,
  view: StartupView,
  readings: Readings,
): StartupDraw {
  if (startup.kind === "finished") return { frame, next: startup };
  if (view === "disabled" || view === "other-renderer")
    return finish(frame, view);
  if (view === "unseen")
    return startup.kind === "playing"
      ? finish(frame, "interrupted")
      : { frame, next: startup };

  const scene = juicedPicture(frame);
  const { incoming } = changingSections(EMPTY, scene.picture, "all");
  // [LAW:no-ambient-temporal-coupling] A pending empty fit has no labels to
  // assemble. Let the ordinary data wake bring the first paint into view.
  if (startup.kind === "ready" && !incoming.some(hasLabel))
    return frame.pending.length
      ? { frame, next: startup }
      : finish(frame, "empty");
  const playing =
    startup.kind === "playing"
      ? startup
      : {
          kind: "playing" as const,
          start: readings.tick,
          assembly: assemble(incoming, startup.seed),
        };
  const elapsed = (readings.tick - playing.start) * 1000;
  const { solids } = sample(playing.assembly(incoming), elapsed);
  // [LAW:single-enforcer] The sampler decides when the last solid settles.
  // Only a moving sample replaces the underlying bar's frame deadline.
  if (!solids.some((solid) => solid.phase === "moving"))
    return finish(frame, "settled");
  return {
    frame: { ...scene.paint(solids), motion: "moves", nextChange: readings.at },
    next: playing,
    event: startup.kind === "ready" ? "started" : undefined,
  };
}
