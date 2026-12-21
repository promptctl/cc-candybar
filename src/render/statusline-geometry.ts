// How many rows of a statusline an agent shows in its terminal. Each agent's
// definition states its own footer, measured on the agent; the actual row
// numbers come from the printed statusline (printed-statusline.ts).

// [LAW:types-are-the-program] How an agent shows a statusline: a footer of
// the terminal's rows over `divisor`, rounded down, of which `kept` rows are
// the agent's own (its prompt box, a hint line) and the rest the statusline's.
export interface StatuslineFooter {
  readonly divisor: number;
  readonly kept: number;
}

// Claude Code insets each terminal row on both sides.
export const CLAUDE_STATUSLINE_INSET = 2;

// The rows an agent shows of a statusline in a terminal `termRows` tall, none
// in a terminal too short to hold one beside the agent's own rows.
export function statuslineRows(
  { divisor, kept }: StatuslineFooter,
  termRows: number,
): number {
  return Math.max(0, Math.floor(termRows / divisor) - kept);
}

// [LAW:types-are-the-program] The rows the agent's pane and its strip hold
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
// statusline the agent would show in the rows the strip leaves its pane, so
// the tallest `s` with `s ≤ floor((split − s) / divisor) − kept`, which is
// `(divisor + 1) · s ≤ split − divisor · kept`. So the bar stands at one
// height on every surface, and the strip leaves the agent's pane its own rows
// beside a footer of the strip's height. A strip is a pane, so it stands a
// row at least.
export function splitStatuslineRows(
  { divisor, kept }: StatuslineFooter,
  split: PaneSplit,
): number {
  return Math.max(1, Math.floor((split - divisor * kept) / (divisor + 1)));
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
// bar, the client's terminal may be the agent's pane trading rows with that
// strip, so the bound is the strips' alone. Otherwise it is what the agent
// shows of a statusline in the client's terminal. Neither known bounds
// nothing.
export function statuslineBound(
  footer: StatuslineFooter,
  termRows: number | undefined,
  strips: StripRows | undefined,
): number {
  return (
    strips ??
    (termRows === undefined ? Infinity : statuslineRows(footer, termRows))
  );
}
