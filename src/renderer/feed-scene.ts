import type { DrawnFrame } from "../dsl/render.js";
import type { Renderer } from "../config/lanes.js";
import { flashBoundary } from "../config/menu-timeout.js";
import { sampledMotion } from "../render/effect.js";
import { isDateInstant, type Instant } from "../utils/instant.js";
import type { MenuIdle } from "./menu-idle.js";

// The fitted work owned by one delivered feed frame. The host's receipt
// decides whether it becomes a baseline, just as it does for placement fades.
export interface FeedScene {
  readonly inputs: symbol;
  readonly viewInputs: readonly unknown[];
  readonly at: Instant;
  readonly renderer: Renderer;
  readonly idle: ReturnType<MenuIdle["period"]>;
  readonly fitsProjection: (next: unknown) => boolean;
  readonly drawn: DrawnFrame;
}

export function sampleFeedScene(
  scene: FeedScene,
  at: Instant,
  idle: FeedScene["idle"],
  timeout: number,
): DrawnFrame | undefined {
  const { drawn } = scene;
  if (
    at < scene.at ||
    drawn.memory.record.passages?.size ||
    isDateInstant(at) !== isDateInstant(scene.at) ||
    idle?.start !== scene.idle?.start
  )
    return undefined;
  let flashUntil = Infinity;
  if (
    idle &&
    scene.idle &&
    idle.wall !== scene.idle.wall &&
    drawn.frame.rows.some((row) => row.kind === "menu")
  ) {
    // Date.now() rounds the wall to whole milliseconds. Keep the fitted
    // flash only while both projections land in the same authored hold.
    if (Math.abs(idle.wall - scene.idle.wall) > 0.001) return undefined;
    const end = flashBoundary(at - idle.wall, timeout);
    if (end !== flashBoundary(at - scene.idle.wall, timeout)) return undefined;
    flashUntil = idle.wall + end;
  }
  let frame = drawn.frame;
  const paint = drawn.sample?.(at);
  // [LAW:one-source-of-truth] The sample's own validity window (a row's
  // layout hold) can end before the paint changes; the fitted rows are
  // only the sample's to give while it still answers for this instant.
  if (drawn.sample && !paint) return undefined;
  if (at >= frame.nextChange) {
    // A full draw decides whether its config can move again once paint stops.
    if (!paint || !Number.isFinite(paint.nextChange)) return undefined;
    frame = { ...frame, ...paint };
  }
  if (flashUntil < frame.nextChange)
    frame = { ...frame, nextChange: flashUntil };
  return {
    ...drawn,
    frame,
    memory: {
      record: drawn.memory.record,
      motion: sampledMotion(drawn.memory.motion, at),
    },
    evaluated: 0,
    // A strip resample cannot change the fitted layout's broken cells.
    cellBreaks: drawn.cellBreaks,
  };
}
