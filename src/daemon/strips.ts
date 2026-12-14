import { splitBetween } from "../tmux-layout.js";
import type { PaneSplit } from "../render/statusline-geometry.js";
import { paneIn, type TmuxHint } from "../tmux-hint.js";
import type { ServerGeometry } from "./pane-visibility.js";

// A tmux bar pane, split off Claude's pane to draw the bar in.
export interface Strip {
  // Claude's pane, which the strip was split off.
  readonly source: Pick<TmuxHint, "socket" | "server" | "pane">;
  readonly pane: string;
}

// [LAW:dataflow-not-control-flow] The split that bounds a session's bar: the
// smallest over the strips the session stands in, so the bar fits beside
// each, as each server last tiled its panes; none while no strip stands
// tiled in its Claude pane's window.
export function splitOf(
  strips: readonly Strip[],
  geometry: (socket: string) => ServerGeometry | null,
): PaneSplit | undefined {
  return strips.reduce<PaneSplit | undefined>((least, { source, pane }) => {
    const read = geometry(source.socket);
    const claude = read && paneIn(read, source);
    const own = read && paneIn(read, { server: source.server, pane });
    const split = claude && own && splitBetween(claude, own);
    return split && (least === undefined || split < least) ? split : least;
  }, undefined);
}
