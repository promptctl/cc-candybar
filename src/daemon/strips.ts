import { stripSizing, type PaneGeometry } from "../tmux-layout.js";
import {
  splitStatuslineRows,
  statuslineRows,
  stripRowsOf,
  type StripRows,
} from "../render/statusline-geometry.js";
import { paneIn, type TmuxHint } from "../tmux-hint.js";
import type { ServerGeometry, TiledPane } from "./pane-visibility.js";

// A tmux bar pane, split off Claude's pane to draw the bar in.
export interface Strip {
  // Claude's pane, which the strip was split off.
  readonly source: Pick<TmuxHint, "socket" | "server" | "pane">;
  readonly pane: string;
}

// [LAW:one-source-of-truth] What one strip leaves the bar, by how its height
// meets Claude's pane: the tallest strip a trade leaves room for, or the rows
// a held strip stands, no more than Claude Code shows of a statusline beside
// it. A strip apart from Claude's pane leaves Claude's pane its rows, which
// bound the bar as the client measures them.
function rowsBeside(claude: TiledPane, own: PaneGeometry): number | undefined {
  const sizing = stripSizing(claude, own, claude.windowLayout);
  switch (sizing.kind) {
    case "trades":
      return splitStatuslineRows(sizing.split);
    case "held":
      return Math.min(statuslineRows(claude.height), own.height);
    case "apart":
      return undefined;
  }
}

// [LAW:dataflow-not-control-flow] The rows a session's strips leave its bar:
// the least over them, so the bar fits beside each, as each server last tiled
// its panes; none while no strip bounds it.
export function stripBound(
  strips: readonly Strip[],
  geometry: (socket: string) => ServerGeometry | null,
): StripRows | undefined {
  const bounds = strips.flatMap(({ source, pane }) => {
    const read = geometry(source.socket);
    const claude = read ? paneIn(read, source) : undefined;
    const own = read
      ? paneIn(read, { server: source.server, pane })
      : undefined;
    const rows = claude && own ? rowsBeside(claude, own) : undefined;
    return rows === undefined ? [] : [rows];
  });
  return bounds.length ? stripRowsOf(Math.min(...bounds)) : undefined;
}
