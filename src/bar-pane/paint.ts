// A frame of the bar, as the bytes that redraw a pane holding nothing else.
//
// [LAW:effects-at-boundaries] Pure: the loop (src/bar-pane/index.ts) writes the
// bytes and sizes the pane to `rows`; this only decides what they are.

import { MOUSE_OFF, MOUSE_ON } from "./mouse.js";
import { changedCells } from "./cell-paint.js";

export interface Paint {
  readonly bytes: string;
  // The pane height that shows the frame whole — one row per bar line.
  readonly rows: number;
}

// The pane's terminal while the bar is drawn in it, and as it is left: the
// cursor hidden, and autowrap off, so a line wider than the pane clips at its
// edge instead of taking a second row. The mouse is reported to the pane while
// it draws, which also stops the terminal opening a link a click lands on: the
// pane delivers it (src/bar-pane/index.ts).
export const DRAWING = "\x1b[?25l\x1b[?7l" + MOUSE_ON;
export const RESTORED = MOUSE_OFF + "\x1b[?25h\x1b[?7h";

// Synchronized output: the terminal shows the whole frame at once.
const FRAME_START = "\x1b[?2026h";
const FRAME_END = "\x1b[?2026l";
// A row's erase takes the current background, so it follows a reset.
const ERASE_RIGHT = "\x1b[0m\x1b[K";
const ERASE_BELOW = "\x1b[0m\x1b[J";

// [LAW:one-source-of-truth] The lines a frame paints: its trailing blank lines
// are not drawn, so a hit map is cut to this count to describe what shows.
export const paintedLines = (frame: string): string[] =>
  frame.replace(/\n+$/, "").split("\n");

// Each line is placed on its own row by cursor position and no newline is
// ever written, so no frame scrolls the pane, whatever height tmux granted it:
// in a pane shorter than the frame, the rows past its bottom land on its last
// row, and the first rows stay where they are. Clear before writing while
// synchronized output is active. With autowrap disabled an erase after the
// rightmost glyph could erase that glyph, too.
export function paint(frame: string, paneRows: number | undefined): Paint {
  const lines = paintedLines(frame);
  const writes = [];
  // An unmeasured pane (stdout is not a TTY) has no bottom to clip at:
  // paint the frame whole, as before pane heights were consulted.
  const height = paneRows ?? lines.length;
  const shown = Math.min(lines.length, height);
  for (let row = 1; row <= shown; row++) {
    const source = lineAtRow(row, height, lines.length)!;
    writes.push(`\x1b[${row}H${ERASE_RIGHT}${lines[source]}`);
  }
  // tmux can treat erase-to-end-of-display from home as a scrollback clear.
  // Start below the content only when such a row exists in the physical pane.
  if (shown < height) writes.push(`\x1b[${shown + 1}H${ERASE_BELOW}`);
  return {
    bytes: FRAME_START + writes.join("") + FRAME_END,
    rows: lines.length,
  };
}

// The previous frame reached this pane at these same dimensions. A clipped
// bottom row can represent several source rows, so a change of geometry or
// an unclippable cell edit goes through the full painter.
export function paintChanges(
  previous: string,
  frame: string,
  rows: number,
  columns: number,
): string {
  if (previous === frame) return "";
  const before = paintedLines(previous);
  const after = paintedLines(frame);
  if (before.length !== after.length || after.length > rows || !(columns > 0))
    return paint(frame, rows).bytes;
  const writes = [];
  for (const [i, line] of after.entries()) {
    const prior = before[i]!;
    if (prior === line) continue;
    const whole = `\x1b[${i + 1}H${ERASE_RIGHT}${line}`;
    const edits = changedCells(prior, line, i + 1, columns, whole);
    if (edits === undefined) return paint(frame, rows).bytes;
    writes.push(
      Buffer.byteLength(edits) < Buffer.byteLength(whole) ? edits : whole,
    );
  }
  const content = writes.join("");
  return content ? FRAME_START + content + FRAME_END : "";
}

// [LAW:one-source-of-truth] Which frame line the pane shows on a terminal row
// (1-based), as paint places them: line i at row i + 1, and the rows past the
// pane's bottom land on its last row, which so shows the frame's last line.
// The hit test asks here, so a press lands on the line the user saw. Null for a
// row below the frame, which is blank.
export function lineAtRow(
  row: number,
  paneRows: number,
  lines: number,
): number | null {
  const last = lines - 1;
  if (row === paneRows && lines > paneRows) return last;
  return row - 1 <= last ? row - 1 : null;
}
