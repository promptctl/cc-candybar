import {
  PANE_LAYOUT,
  readPaneLayout,
  splitBetween,
  tiledBelow,
} from "../bar-window/layout-facts.js";
import type { Launcher } from "../proc/launcher.js";
import { runTmuxAsync, type TmuxRun } from "../proc/tmux.js";
import type { TmuxHint } from "../tmux-hint.js";

// [LAW:single-enforcer] The one way the bar pane takes the height of its
// frame. While it is the pane right below Claude's in its column it is a
// strip, and its height changes by a resize of Claude's pane: tmux gives a
// resized pane's rows to or from the next pane in its column, so the rows the
// two divide, which bound the bar, hold still whatever is tiled below. A bar
// pane anywhere else holds no strip and resizes itself. A zoomed window is
// left as it is, since a resize would unzoom it.
export async function resizeBarPane(
  launcher: Pick<Launcher, "launch">,
  // The bar pane, on the server it was split on.
  own: TmuxHint,
  // Claude's pane, which the bar pane was split off.
  source: string,
  rows: number,
): Promise<TmuxRun> {
  const read = await runTmuxAsync(launcher, own, "bar-pane.tmux", [
    ["display-message", "-p", "-t", source, PANE_LAYOUT],
    ["display-message", "-p", "-t", own.pane, PANE_LAYOUT],
  ]);
  if (read.kind !== "ok") return read;
  const [claude, bar] = read.stdout
    .trimEnd()
    .split("\n")
    .map((line) => readPaneLayout(line.split("|")));
  if (!claude || !bar) throw new Error("tmux returned no pane layout");
  const resize = tiledBelow(claude, bar)
    ? `resize-pane -t ${source} -y ${Math.max(1, splitBetween(claude, bar) - rows)}`
    : `resize-pane -t ${own.pane} -y ${rows}`;
  return runTmuxAsync(launcher, own, "bar-pane.tmux", [
    ["if-shell", "-F", "-t", own.pane, "#{==:#{window_zoomed_flag},0}", resize],
  ]);
}
