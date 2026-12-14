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

// [LAW:types-are-the-program] The rows Claude's pane and a strip split off
// below it (the tmux bar pane, or the window's reserved pane) divide between
// them, the divider aside: each keeps at least one. Only splitRowsOf makes one.
declare const SPLIT_ROWS: unique symbol;
export type SplitRows = number & { readonly [SPLIT_ROWS]: true };

export function splitRowsOf(rows: number): SplitRows {
  if (!Number.isSafeInteger(rows) || rows < 2)
    throw new RangeError(
      `the rows a strip and Claude's pane divide are a whole number, at least 2, not ${rows}`,
    );
  return rows as SplitRows;
}

// The most rows a strip split off below Claude's pane may take while the
// statusline in the rest of the pane still shows as many, and none where the
// pane could keep no row. `splitRows` is the rows the pane and the strip
// divide between them. A bound read off the pane's rows alone would chase the
// strip: the strip shrinks the pane, which shrinks the bound, which shrinks
// the strip, which grows the pane, and at some heights it never settles. The
// sum holds still while the strip is the last pane in its column. tmux grows a
// pane from the one below it first, so a strip with a pane under it leaves
// Claude's pane whole and the sum grows with the strip: the strip climbs to
// the bound a read at a time, never back, and can settle a row short of the
// statusline beside it.
export function splitStatuslineRows(splitRows: number): number {
  // The strip's rows count against the pane's, so the rows that fit fall as
  // the strip grows: the answer is the largest that still fits.
  let rows = Math.max(0, Math.min(statuslineRows(splitRows), splitRows - 1));
  while (rows > 1 && rows > statuslineRows(splitRows - rows)) rows--;
  return rows;
}

// [LAW:one-source-of-truth] The most rows Claude Code shows of a statusline,
// by what is known of the rows it has: the terminal's rows as the client
// measured them, and, while a strip stands below Claude's pane, the rows the
// two divide. Every surface showing the bar bounds it here, so the statusline
// and a strip beside it show the same rows. A strip at the foot of its column
// takes its rows from the pane, so the pane's own measure moves with the
// strip; the divided rows hold the bound still. Infinity while neither was
// measured.
export function statuslineShows(
  termRows: number | undefined,
  splitRows: SplitRows | undefined,
): number {
  return Math.min(
    termRows === undefined ? Infinity : statuslineRows(termRows),
    splitRows === undefined ? Infinity : splitStatuslineRows(splitRows),
  );
}
