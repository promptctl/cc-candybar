// [LAW:one-source-of-truth] What Claude Code shows of the rows a statusline
// command prints: how wide a row may be, and how many rows it shows. Every
// surface that has to fit Claude Code's statusline reads its extent here.
// Measured on Claude Code 2.1.332 in tmux at 16, 24, 31 and 40 terminal rows;
// re-measure when a Claude Code release moves its footer.
//
// [LAW:effects-at-boundaries] Pure: the client measures its terminal and the
// size arrives as a hint, so nothing here reads the environment or a stream.

// Claude Code insets the statusline by two columns on each side and cuts every
// row at what remains, ending it in "…", so a row drawn wider loses its right
// end, which on a full-width row holds a control. A narrower row only leaves
// cells empty, so the reserve takes both margins even where a Claude Code mode
// draws the footer without them.
const MARGIN_COLS = 2;

// [LAW:single-enforcer] The canonical raw-cols → usable-cols transform; there
// is no parallel `cols - N` math anywhere.
export function applyClaudeCodeReserve(rawCols: number): number {
  return Math.max(1, rawCols - 2 * MARGIN_COLS);
}

// In fullscreen Claude Code holds its footer (the prompt box, the statusline
// and the hint line under it) to half the terminal less one row, and clips
// whatever is taller from the bottom, so a statusline that runs long loses its
// last rows, then its hint line. A statusline command is not told the mode,
// and outside fullscreen the footer has more room, so the fullscreen account
// holds in both.
const FOOTER_ROWS_LESS = 1;
// Two borders around a one-line input.
const PROMPT_BOX_ROWS = 3;
const HINT_LINE_ROWS = 1;

// The most rows Claude Code shows of a statusline on a terminal `termRows`
// tall, keeping its hint line in view. Never under one: the first row shows
// on any terminal where Claude Code shows the statusline at all.
export function statuslineRows(termRows: number): number {
  return Math.max(
    1,
    Math.floor(termRows / 2) -
      FOOTER_ROWS_LESS -
      PROMPT_BOX_ROWS -
      HINT_LINE_ROWS,
  );
}

// The most rows a strip split off below Claude's pane may take while the
// statusline in the rest of the pane still shows as many. `splitRows` is the rows
// the pane and the strip divide between them, which the strip's own height
// cannot move. A bound read off the pane's rows alone would: the strip shrinks
// the pane, which shrinks the bound, which shrinks the strip, which grows the
// pane, and at some heights it never settles.
export function splitStatuslineRows(splitRows: number): number {
  // The strip's rows count against the pane's, so the rows that fit fall as
  // the strip grows: the answer is the largest that still fits.
  let rows = statuslineRows(splitRows);
  while (rows > 1 && rows > statuslineRows(splitRows - rows)) rows--;
  return rows;
}
