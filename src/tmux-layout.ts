import { PANE_ID } from "./daemon/pane-subscription.js";
import { paneSplitOf, type PaneSplit } from "./render/statusline-geometry.js";

// [LAW:one-source-of-truth] The tmux facts a pane's place is read from. A
// window follower and the bar pane read them, and the host's observer of the
// server reads the same formats on each event, waking followers only when
// what they show differs. A field a follower lays out from that is missing
// here would move without waking it.
// A pane runs a process as the host's observer reads it: one kept after its
// process exited has no pid.
export const PANE_LAYOUT =
  "#{pane_id}|#{session_id}|#{window_id}|#{pane_left}|#{pane_top}|#{pane_width}|#{pane_height}|#{window_zoomed_flag}|#{pane_active}|#{?pane_pid,1,0}|#{?pane_floating_flag,#{pane-border-lines},}";
export const CLIENT_LAYOUT =
  "#{client_tty}|#{client_pid}|#{session_id}|#{window_id}|#{client_control_mode}|#{window_offset_x}|#{window_offset_y}|#{status-position}|#{status}";

// One pane in one window it is linked into, as a `PANE_LAYOUT` row says.
export interface PaneLayout {
  readonly pane: string;
  readonly session: string;
  readonly window: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  // Whether its window is zoomed, which hides the tiled geometry until it
  // unzooms.
  readonly zoomed: boolean;
  readonly active: boolean;
  // A pane kept after its process exited runs nothing.
  readonly running: boolean;
  // [LAW:types-are-the-program] The cells of border a floating pane draws
  // around itself; null for a pane tiled in its window's layout.
  readonly floating: 0 | 1 | null;
}

// Where a pane is tiled, which is the same in every session its window is
// linked into.
export type PaneGeometry = Omit<PaneLayout, "session">;

// How many `|`-separated fields a `PANE_LAYOUT` row holds; a read that asks
// for more holds them after these.
export const PANE_LAYOUT_FIELDS = PANE_LAYOUT.split("|").length;

const ID = { pane: PANE_ID, session: /^\$\d+$/, window: /^@\d+$/ };
// [LAW:parse-dont-validate] The one reader of a count tmux prints.
export const count = (word: string | undefined): number => {
  if (word === undefined || !/^\d+$/.test(word))
    throw new Error("tmux returned an invalid count");
  return Number(word);
};
const flag = (word: string): boolean => {
  if (word !== "0" && word !== "1")
    throw new Error("tmux returned an invalid pane flag");
  return word === "1";
};

// [LAW:parse-dont-validate] The one reader of a `PANE_LAYOUT` row's fields,
// for the host's observer and a window follower alike.
export function readPaneLayout(fields: readonly string[]): PaneLayout {
  if (fields.length !== PANE_LAYOUT_FIELDS)
    throw new Error("tmux returned an incomplete pane layout row");
  const [pane, session, window, left, top, width, height] = fields as string[];
  const [zoomed, active, running, floating] = fields.slice(7) as string[];
  if (
    !ID.pane.test(pane!) ||
    !ID.session.test(session!) ||
    !ID.window.test(window!)
  )
    throw new Error("tmux returned an invalid pane layout identity");
  return {
    pane: pane!,
    session: session!,
    window: window!,
    left: count(left!),
    top: count(top!),
    width: count(width!),
    height: count(height!),
    zoomed: flag(zoomed!),
    active: flag(active!),
    running: flag(running!),
    floating: floating === "" ? null : floating === "none" ? 0 : 1,
  };
}

// The rows a pane and a strip split off it divide, the border between them
// aside: a resize of the pane moves rows across that border alone, so the
// strip's height is the split less the pane's.
export const splitBetween = (
  pane: Pick<PaneGeometry, "height">,
  strip: Pick<PaneGeometry, "height">,
): PaneSplit => paneSplitOf(pane.height + strip.height);

// [LAW:single-enforcer] Whether a strip stands right below a pane in its
// column: tiled in the same window, its top edge on the pane's bottom border,
// and starting at the pane's column. tmux gives a resized pane's rows to or
// from the next pane in its column, so only such a strip shares the border a
// resize of the pane moves. A zoomed window hides the tiled geometry, and a
// floating pane sits over the tiles.
export const tiledBelow = (pane: PaneGeometry, strip: PaneGeometry): boolean =>
  pane.window === strip.window &&
  !pane.zoomed &&
  pane.floating === null &&
  strip.floating === null &&
  strip.left === pane.left &&
  strip.top === pane.top + pane.height + 1;
