// [LAW:one-source-of-truth] The marks a printed statusline's edge rows carry
// (printed-statusline.ts), one per kind of edge. The window helper is generated
// with them (window-schema.ts), so it finds on a terminal's screen the marks
// tmux's search finds in a pane.
//
// Each is a Unicode space, blank and one column wide, so it takes the place of
// a space and the row measures as it did. Claude Code escapes invisible format
// characters (joiners, variation selectors, zero-width spaces) as `<U+XXXX>`
// text, and keeps these spaces and the braille blank as themselves.
export const ROW_MARKS = {
  poll: "\u2002",
  pushed: "\u2003",
  end: "\u2004",
  onePoll: "\u2005",
  onePush: "\u2006",
} as const;

export type MarkName = keyof typeof ROW_MARKS;

// [LAW:types-are-the-program] A blank braille cell: one column, drawn blank,
// and kept by Claude where it trims a line's spaces. Prose never holds it, so a
// mark counts only with this cell after it on its row, and a typographic space
// in a transcript or a document on the screen is never read as a mark.
export const BLANK = "\u2800";
