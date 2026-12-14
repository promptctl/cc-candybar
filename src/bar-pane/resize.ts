import {
  PANE_LAYOUT,
  WINDOW_LAYOUT,
  readPaneLayout,
  readWindowLayout,
  stripSizing,
  type StripSizing,
} from "../tmux-layout.js";
import type { Launcher } from "../proc/launcher.js";
import { runTmuxAsync, type TmuxRun } from "../proc/tmux.js";
import type { TmuxHint } from "../tmux-hint.js";

// The resize that gives the strip `rows`, by how its height meets Claude's
// pane. A trade resizes the upper row of the two, which is never last, so
// tmux moves the border below it; the lower one keeps a row at least.
function resizeOf(
  sizing: StripSizing,
  claude: string,
  strip: string,
  rows: number,
): string | null {
  switch (sizing.kind) {
    case "trades": {
      const own = Math.min(rows, sizing.split - 1);
      return sizing.strip === "above"
        ? `resize-pane -t ${strip} -y ${own}`
        : `resize-pane -t ${claude} -y ${sizing.split - own}`;
    }
    case "apart":
      return `resize-pane -t ${strip} -y ${rows}`;
    case "held":
      return null;
  }
}

// [LAW:single-enforcer] The one way the bar pane takes the height of its
// frame, read off tmux as it stands now, since the rows a resize moves are
// those of the layout it meets. A zoomed window is left as it is, since a
// resize would unzoom it.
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
    ["display-message", "-p", "-t", source, WINDOW_LAYOUT],
  ]);
  if (read.kind !== "ok") return read;
  const [claude, bar, window] = read.stdout
    .trimEnd()
    .split("\n")
    .map((line) => line.split("|"));
  if (!claude || !bar || !window)
    throw new Error("tmux returned no pane layout");
  const resize = resizeOf(
    stripSizing(
      readPaneLayout(claude),
      readPaneLayout(bar),
      readWindowLayout(window).root,
    ),
    source,
    own.pane,
    rows,
  );
  if (resize === null) return read;
  return runTmuxAsync(launcher, own, "bar-pane.tmux", [
    ["if-shell", "-F", "-t", own.pane, "#{==:#{window_zoomed_flag},0}", resize],
  ]);
}
