import { stripSizing, type StripSizing } from "../tmux-layout.js";
import {
  splitStatuslineRows,
  statuslineRows,
  stripRowsOf,
  type StatuslineFooter,
  type StripRows,
} from "../render/statusline-geometry.js";
import { paneIn, type TmuxHint } from "../tmux-hint.js";
import type { ServerGeometry, TiledPane } from "./pane-visibility.js";

// A tmux bar pane, split off the agent's pane to draw the bar in.
export interface Strip {
  // The agent's pane, which the strip was split off.
  readonly source: Pick<TmuxHint, "socket" | "server" | "pane">;
  readonly pane: string;
}

interface Tiled {
  readonly agent: TiledPane;
  readonly own: TiledPane;
  readonly sizing: StripSizing;
}

// [LAW:single-enforcer] The agent's pane and the strip as the strip's server
// last tiled them, and how the strip's height meets the agent's pane there; none until
// the host has read both. A strip it has not read is neither resized nor
// bounds the bar: how a resize would move it is unknown, and so is its height.
function tiled(strip: Strip, read: ServerGeometry | null): Tiled | undefined {
  const agent = read ? paneIn(read, strip.source) : undefined;
  const own = read
    ? paneIn(read, { server: strip.source.server, pane: strip.pane })
    : undefined;
  return agent && own
    ? { agent, own, sizing: stripSizing(agent, own, agent.windowLayout) }
    : undefined;
}

// [LAW:one-source-of-truth] What one strip leaves the bar, by how its height
// meets the agent's pane: the tallest strip a trade leaves room for, or the
// rows a held strip stands, no more than the agent shows of a statusline
// beside it. A strip apart from the agent's pane leaves that pane its rows,
// which bound the bar as the client measures them.
function rowsBeside(
  { agent, own, sizing }: Tiled,
  footer: StatuslineFooter,
): number | undefined {
  switch (sizing.kind) {
    case "trades":
      return splitStatuslineRows(footer, sizing.split);
    case "held":
      return Math.min(statuslineRows(footer, agent.height), own.height);
    case "apart":
      return undefined;
  }
}

// [LAW:dataflow-not-control-flow] The rows a session's strips leave its bar:
// the least over them, so the bar fits beside each, as each server last tiled
// its panes, by the footer of the session's agent; none while no strip bounds
// it.
export function stripBound(
  strips: readonly Strip[],
  geometry: (socket: string) => ServerGeometry | null,
  footer: StatuslineFooter,
): StripRows | undefined {
  const bounds = strips.flatMap((strip) => {
    const at = tiled(strip, geometry(strip.source.socket));
    const rows = at && rowsBeside(at, footer);
    return rows === undefined ? [] : [rows];
  });
  return bounds.length ? stripRowsOf(Math.min(...bounds)) : undefined;
}

// Whether the strip keeps the rows the person gives it, as its server last
// tiled it, or the host has not read it.
export const heldStrip = (strip: Strip, read: ServerGeometry | null): boolean =>
  (tiled(strip, read)?.sizing.kind ?? "held") === "held";
