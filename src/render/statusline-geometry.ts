// [LAW:one-source-of-truth] Claude Code's statusline rows: how many rows of
// its terminal Claude Code gives the statusline it prints, and where. Every
// surface that draws the bar is bounded here, so a Claude Code release that
// moves its footer is corrected in this file alone; its columns are the
// agent's statusline reserve. Measured against Claude Code 2.1.332 in
// fullscreen tmux; re-measure when a release moves it.
//
// A statusline command is not told whether Claude Code runs fullscreen, and
// outside fullscreen its footer has more room, so the fullscreen account
// bounds both modes.

// Claude Code's footer is `floor(rows / 2) − 1` rows of its terminal, and it
// clips the footer's bottom past that. The prompt box and the hint line share
// the footer with the statusline.
const PROMPT_BOX_ROWS = 3;
const HINT_ROWS = 1;
const footerRows = (termRows: number): number => Math.floor(termRows / 2) - 1;

// The rows Claude Code shows of a statusline in a terminal `termRows` tall,
// none in a terminal too short to hold it beside the prompt box.
export function statuslineRows(termRows: number): number {
  return Math.max(0, footerRows(termRows) - PROMPT_BOX_ROWS - HINT_ROWS);
}

// Where Claude Code draws a statusline `rows` tall in a terminal `termRows`
// tall, counted from the terminal's top: right above the hint line, which
// ends the footer on the terminal's last row, and no taller than the rows it
// shows. Fullscreen anchors the footer there; a classic session's footer
// reaches it once the transcript fills the terminal.
export function statuslinePlace(
  termRows: number,
  rows: number,
): { readonly top: number; readonly rows: number } {
  const shown = Math.min(rows, statuslineRows(termRows));
  return { top: termRows - HINT_ROWS - shown, rows: shown };
}

// [LAW:types-are-the-program] The rows Claude's pane and a strip tiled right
// after it divide, the border between them aside. A strip only ever changes
// height across that border, so the split holds still while the strip grows
// and shrinks. Each holds a row at least, so a split is two rows at least.
declare const PANE_SPLIT: unique symbol;
export type PaneSplit = number & { readonly [PANE_SPLIT]: true };

export function paneSplitOf(rows: number): PaneSplit {
  if (!Number.isSafeInteger(rows) || rows < 2)
    throw new RangeError(
      `a pane split is a whole number of rows, two at least, not ${rows}`,
    );
  return rows as PaneSplit;
}

// The tallest strip a split leaves room for: one no taller than the
// statusline Claude Code would show in the rows the strip leaves Claude's
// pane. So the bar stands at one height on every surface, and the strip
// leaves Claude's pane its prompt box and hint line beside a footer of its
// own height. A strip is a pane, so it stands a row at least.
export function splitStatuslineRows(split: PaneSplit): number {
  let strip = 1;
  while (strip + 1 < split && strip + 1 <= statuslineRows(split - strip - 1))
    strip += 1;
  return strip;
}

// The rows every surface showing the bar may fill. While a strip stands right
// below Claude's pane, the client's terminal is Claude's pane, whose rows move
// with the strip's, so the bound is read off the split alone: the tallest
// strip it leaves room for. Otherwise it is what Claude Code shows of a
// statusline in the client's terminal. Neither known bounds nothing.
export function statuslineBound(
  termRows: number | undefined,
  split: PaneSplit | undefined,
): number {
  if (split !== undefined) return splitStatuslineRows(split);
  return termRows === undefined ? Infinity : statuslineRows(termRows);
}
