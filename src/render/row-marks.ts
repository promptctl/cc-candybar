// [LAW:one-source-of-truth] The marks a printed statusline's edge rows carry
// (printed-statusline.ts), one per kind of edge. The window helper is generated
// with them (window-schema.ts), so it finds on a terminal's screen the marks
// tmux's search finds in a pane.
//
// Each is a Unicode space: blank and one column wide, so a mark replaces a
// blank cell and the row looks and measures as it did. Claude Code escapes
// invisible format characters (joiners, variation selectors, zero-width
// spaces) as `<U+XXXX>` text, and keeps these spaces as themselves.
export const ROW_MARKS = {
  poll: "\u2002",
  pushed: "\u2003",
  end: "\u2004",
  onePoll: "\u2005",
  onePush: "\u2006",
} as const;
