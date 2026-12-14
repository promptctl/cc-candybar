// [LAW:one-source-of-truth] The tmux facts a window follower lays out from.
// The follower reads them, and the host's observer of the server reads the
// same formats whenever the server may have changed, waking followers only
// when what they show differs. A field a follower lays out from that is
// missing here would move without waking it.
// A pane runs a process as the host's observer reads it: one kept after its
// process exited has no pid.
export const PANE_LAYOUT =
  "#{pane_id}|#{session_id}|#{window_id}|#{pane_left}|#{pane_top}|#{pane_width}|#{pane_height}|#{window_zoomed_flag}|#{pane_active}|#{?pane_pid,1,0}|#{?pane_floating_flag,#{pane-border-lines},}";
export const CLIENT_LAYOUT =
  "#{client_tty}|#{client_pid}|#{session_id}|#{window_id}|#{client_control_mode}|#{window_offset_x}|#{window_offset_y}|#{status-position}|#{status}";
