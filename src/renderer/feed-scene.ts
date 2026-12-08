import type { DrawnFrame } from "../dsl/render.js";
import type { Renderer } from "../config/lanes.js";
import { sampledMotion } from "../render/effect.js";
import type { Instant } from "../utils/instant.js";

// The fitted work owned by one delivered feed frame. The host's receipt
// decides whether it becomes a baseline, just as it does for placement fades.
export interface FeedScene {
  readonly inputs: symbol;
  readonly viewInputs: readonly unknown[];
  readonly at: Instant;
  readonly renderer: Renderer;
  readonly idleSince: Instant | null;
  readonly fitsProjection: (next: unknown) => boolean;
  readonly drawn: DrawnFrame;
}

export function sampleFeedScene(
  scene: FeedScene,
  at: Instant,
): DrawnFrame | undefined {
  const { drawn } = scene;
  if (at < scene.at || drawn.memory.record.passages?.size) return undefined;
  let frame = drawn.frame;
  if (at >= frame.nextChange) {
    const paint = drawn.sample?.(at);
    // A full draw decides whether its config can move again once paint stops.
    if (!paint || !Number.isFinite(paint.nextChange)) return undefined;
    frame = { ...frame, ...paint };
  }
  return {
    ...drawn,
    frame,
    memory: {
      record: drawn.memory.record,
      motion: sampledMotion(drawn.memory.motion, at),
    },
    evaluated: 0,
    cellBreaks: 0,
  };
}
