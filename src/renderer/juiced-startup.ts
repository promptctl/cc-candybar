import type { Drawing } from "../config/lanes.js";
import { assemble, sample } from "../render/choreography.js";
import type { Frame } from "../render/frame.js";
import { hasLabel, juicedPicture } from "../render/juiced-glyphs.js";
import type { Picture } from "../render/picture.js";
import { changingSections, type Section } from "../render/sections.js";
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

export type StartupView = "juiced" | "passive" | "covered" | "disabled";

// [LAW:single-enforcer] Only the statusline feed can show Juiced startup.
// A local window's commit runs outside the renderer mailbox. Polls and
// hidden feeds leave a configured Juiced feed's clock alone.
export function startupViewOf(
  drawing: Drawing,
  enabled: boolean,
  body: { readonly visible: boolean; readonly covered: boolean },
): StartupView {
  if (drawing.by === "request" || drawing.surface === "window" || !body.visible)
    return "passive";
  if (!enabled) return "disabled";
  return body.covered ? "covered" : "juiced";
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
  readonly from: Startup;
  readonly next: Startup;
  readonly event: StartupDecision;
}

interface StartupDraw {
  readonly frame: Frame;
  readonly change?: StartupChange;
}

const finish = (
  from: Startup,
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
  if (startup.kind === "finished" || view === "passive") return { frame };
  if (view === "disabled") return finish(startup, frame, view);
  if (view === "covered")
    return startup.kind === "playing"
      ? finish(startup, frame, "interrupted")
      : { frame };

  const scene = juicedPicture(frame);
  const { incoming } = changingSections(EMPTY, scene.picture, "all");
  const labels: Section[] = [];
  const held: Section[] = [];
  for (const section of incoming)
    (hasLabel(section) ? labels : held).push(section);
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
          assembly: assemble(labels, startup.seed),
        };
  const elapsed = (readings.tick - playing.start) * 1000;
  const { solids } = sample({ ...playing.assembly(labels), held }, elapsed);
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
