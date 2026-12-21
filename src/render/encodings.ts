// How a drawn frame crosses the wire: to a client that asked for a render, and
// to a lane's subscribers.

// [LAW:no-mode-explosion] A render is answered in one of two encodings: the
// ANSI a terminal prints, or the Frame. The cap is these two, and the second
// has no exit, since a reader holding one render's answer has no other way to
// read the bar once decoding is ruled out.
export const RENDER_ENCODINGS = ["ansi", "frame"] as const;
export type RenderEncoding = (typeof RENDER_ENCODINGS)[number];

// A lane's pushed frames take a render encoding, or the ANSI with its hit map
// beside it: a follower that reads the mouse itself in a terminal (the tmux bar
// pane, whose mouse mode turns the terminal's own links off) finds where a
// pointer can act from the hit map, as a Frame's reader finds it on each run.
// [LAW:no-mode-explosion] The cap is these three, one per kind of reader: a
// terminal that opens the links itself, a terminal follower that hit-tests,
// and a page.
export type FeedEncoding = RenderEncoding | "hit-mapped";

// [LAW:decomposition] A hit map tells the follower where its pointer
// can act. It changes neither the ANSI drawing nor its animations.
export const FEED_ENCODINGS = {
  ansi: { renderer: "ansi", pointer: false },
  "hit-mapped": { renderer: "ansi", pointer: true },
  frame: { renderer: "webkit", pointer: true },
} as const satisfies Record<
  FeedEncoding,
  { renderer: string; pointer: boolean }
>;
export type AnimationRenderer =
  (typeof FEED_ENCODINGS)[FeedEncoding]["renderer"];

// [LAW:one-source-of-truth] The animation rate for a visible surface. The feed and
// the spinner share this cadence. A click that changes the session view can
// publish an additional frame immediately.
export const MOVING_FPS = 30;
