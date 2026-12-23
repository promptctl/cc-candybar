// [LAW:one-source-of-truth] The combining grapheme joiner whose run lengths
// mark a printed statusline's edge rows (printed-statusline.ts). The window
// helper is generated with it (window-schema.ts), so it finds the same runs on
// a terminal's screen that tmux's search finds in a pane.
export const MARK_JOINER = "͏";
