// [LAW:one-source-of-truth] The tmux facts a window follower lays out from.
// The follower reads them, and the host's observer of the server reads the
// same formats on each event, waking followers only when what they show
// differs and reading where each pane tiles. A field a follower lays out from
// that is missing here would move without waking it.
// A pane runs a process as the host's observer reads it: one kept after its
// process exited has no pid.
export const PANE_LAYOUT =
  "#{pane_id}|#{session_id}|#{window_id}|#{pane_left}|#{pane_top}|#{pane_width}|#{pane_height}|#{window_zoomed_flag}|#{pane_active}|#{?pane_pid,1,0}|#{?pane_floating_flag,#{pane-border-lines},}";
export const CLIENT_LAYOUT =
  "#{client_tty}|#{client_pid}|#{session_id}|#{window_id}|#{client_control_mode}|#{window_offset_x}|#{window_offset_y}|#{status-position}|#{status}";

// One pane as PANE_LAYOUT reads it: where it sits, its cells in its window.
export interface PaneLayout {
  readonly pane: string;
  readonly session: string;
  readonly window: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  // Its window is zoomed.
  readonly zoomed: boolean;
  readonly active: boolean;
  readonly runs: boolean;
  // [LAW:types-are-the-program] A floating pane sits over its window's tiles
  // and takes none of their rows, its border 0 or 1 cells wide. null while the
  // pane is a tile of its window's layout.
  readonly floating: { readonly border: 0 | 1 } | null;
}

const PANE_ROW =
  /^(%\d+)\|(\$\d+)\|(@\d+)\|(\d+)\|(\d+)\|(\d+)\|(\d+)\|([01])\|([01])\|([01])\|([^|]*)(?:\|(.*))?$/u;

// [LAW:parse-dont-validate] Every reader of a row that starts with
// PANE_LAYOUT reads it here: the pane it describes, then the fields the
// reader's own format appends after it.
export function readPaneLayout(row: string): [PaneLayout, ...string[]] {
  const fields = PANE_ROW.exec(row);
  if (!fields) throw new Error(`tmux returned an invalid pane row: ${row}`);
  const [, pane, session, window, left, top, width, height] = fields;
  const [zoomed, active, runs, floating, appended] = fields.slice(8);
  return [
    {
      pane: pane!,
      session: session!,
      window: window!,
      left: Number(left),
      top: Number(top),
      width: Number(width),
      height: Number(height),
      zoomed: zoomed === "1",
      active: active === "1",
      runs: runs === "1",
      floating: floating ? { border: floating === "none" ? 0 : 1 } : null,
    },
    ...(appended === undefined ? [] : appended.split("|")),
  ];
}
