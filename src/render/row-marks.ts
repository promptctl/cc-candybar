// [LAW:one-source-of-truth] The character every cell of the bar is padded
// with, which marks the rows Claude prints it on. A blank braille cell is one
// column, drawn blank, and Claude keeps it where it trims a line's spaces and
// escapes invisible characters. Prose does not hold it, so the topmost line
// holding it on a screen is the statusline's first row. The window helper is
// generated with it (window-schema.ts), so it finds on a terminal's screen
// the row tmux's search finds in a pane.
export const ROW_MARK = "\u2800";

// [LAW:one-source-of-truth] Text that draws no ink: whitespace, and the row
// mark, which draws as a blank. A pad holds the mark, not a space, so whatever
// asks whether a cell is empty asks this rather than trimming.
export const blank = (text: string): boolean =>
  text.replaceAll(ROW_MARK, "").trim() === "";
