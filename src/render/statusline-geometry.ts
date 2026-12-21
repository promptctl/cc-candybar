// How many rows can fit in Claude Code 2.1.332. The actual row numbers
// come from the printed statusline (printed-statusline.ts).
//
// A statusline command is not told whether Claude Code runs fullscreen, and
// outside fullscreen its footer has more room, so the fullscreen account
// bounds both modes.

// Claude Code's footer is `floor(rows / 2) − 1` rows of its terminal, and it is
// taken to clip the footer's bottom past that (no capture backs this yet, see
// .claude/memory/frames-and-lanes.md). The prompt box and the hint line share
// the footer with the statusline, so of half the terminal the statusline goes
// without the footer's one row and theirs.
// Claude insets each terminal row on both sides.
export const CLAUDE_STATUSLINE_INSET = 2;
const PROMPT_BOX_ROWS = 3;
const HINT_ROWS = 1;
const UNSHOWN_ROWS = 1 + PROMPT_BOX_ROWS + HINT_ROWS;

// The rows Claude Code shows of a statusline in a terminal `termRows` tall,
// none in a terminal too short to hold it beside the prompt box.
export function statuslineRows(termRows: number): number {
  return Math.max(0, Math.floor(termRows / 2) - UNSHOWN_ROWS);
}

// [LAW:types-are-the-program] The rows Claude's pane and its strip hold
// together, the border between them aside, while the two trade rows across
// that border alone (`stripSizing`): the split holds still as the strip grows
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
// pane, so the tallest `s` with `s ≤ floor((split − s) / 2) − UNSHOWN_ROWS`,
// which is `3s ≤ split − 2 · UNSHOWN_ROWS`. So the bar stands at one height on
// every surface, and the strip leaves Claude's pane its prompt box and hint
// line beside a footer of its own height. A strip is a pane, so it stands a
// row at least.
export function splitStatuslineRows(split: PaneSplit): number {
  return Math.max(1, Math.floor((split - 2 * UNSHOWN_ROWS) / 3));
}

// [LAW:types-are-the-program] The most rows a session's bar may stand in the
// strips it is drawn in, a whole number. The host reads it off its one
// observer of tmux, which sees how each strip changes height.
declare const STRIP_ROWS: unique symbol;
export type StripRows = number & { readonly [STRIP_ROWS]: true };

export function stripRowsOf(rows: number): StripRows {
  if (!Number.isSafeInteger(rows) || rows < 0)
    throw new RangeError(
      `a strip's rows are a whole number, zero or more, not ${rows}`,
    );
  return rows as StripRows;
}

// The rows every surface showing the bar may fill. While a strip bounds the
// bar, the client's terminal may be Claude's pane trading rows with that
// strip, so the bound is the strips' alone. Otherwise it is what Claude Code
// shows of a statusline in the client's terminal. Neither known bounds
// nothing.
export function statuslineBound(
  termRows: number | undefined,
  strips: StripRows | undefined,
): number {
  return (
    strips ?? (termRows === undefined ? Infinity : statuslineRows(termRows))
  );
}
