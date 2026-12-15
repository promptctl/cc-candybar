// Column order of the independent pane, window and client data supplied by
// the command fixtures. A changed query must not receive the old columns.
export const paneColumns =
  "#{pane_id}|#{session_id}|#{window_id}|#{pane_left}|#{pane_top}|#{pane_width}|#{pane_height}|#{window_zoomed_flag}|#{pane_active}|#{?pane_pid,1,0}|#{?pane_floating_flag,#{pane-border-lines},}";
export const clientColumns =
  "#{client_tty}|#{client_pid}|#{session_id}|#{window_id}|#{client_control_mode}|#{?window_offset_x,#{window_offset_x},0}|#{?window_offset_y,#{window_offset_y},0}|#{status-position}|#{status}";
export const windowColumns = "#{window_id}|#{window_layout}";
