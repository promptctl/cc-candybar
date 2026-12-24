import { CLAUDE_CODE_AGENT_ID } from "../agents/claude-code.js";
import { roleOf } from "../daemon/foundations/sighting-roles.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { tmuxPaneOf, type TmuxHint } from "../tmux-hint.js";
import type { Frame, Row } from "./frame.js";
import { ROW_MARK } from "./row-marks.js";

// [LAW:types-are-the-program] Where a Claude statusline's rows print: in the
// tmux pane Claude runs in, or straight onto the terminal Claude's own process
// writes to, or nowhere this host can name, and why. tmux is what knows a
// pane's place, clients and copy mode; without it the terminal's own screen
// holds the rows.
export type PrintSite =
  | { readonly kind: "pane"; readonly pane: TmuxHint }
  | { readonly kind: "terminal"; readonly pid: number }
  | { readonly kind: "refused"; readonly reason: string };

// [LAW:single-enforcer] The one decision of where a checked request's
// statusline prints, read by the host's answer path and the renderer's draw
// alike, so both always agree on where its rows are taken and whether the
// frame carries its terminal parts. An answer also needs an ANSI encoding to print
// there, which the answer path checks, because a frame is drawn by its client.
export function printSite({
  sighting,
  hints,
}: CheckedRenderRequest): PrintSite {
  if (
    sighting.agent !== CLAUDE_CODE_AGENT_ID ||
    roleOf(hints.client ?? null) !== "statusline"
  )
    return {
      kind: "refused",
      reason: "this client does not draw a Claude Code statusline",
    };
  if (hints.tmux !== null) {
    const pane = tmuxPaneOf(hints.tmux);
    return pane.kind === "pane" ? { kind: "pane", pane: pane.hint } : pane;
  }
  return sighting.pid === undefined
    ? {
        kind: "refused",
        reason:
          "the statusline client did not name Claude Code's process, so the terminal its rows print on is not known",
      }
    : { kind: "terminal", pid: sighting.pid };
}

// Whether a site prints rows at all: a refused one does not.
export const prints = (site: PrintSite): boolean => site.kind !== "refused";

// Claude trims empty lines. A row of the row mark survives trimming and marks
// the top of the reserved rows, leaving the real bar anchored at the bottom.
export function reserveStatusline<Link>(
  frame: Frame<Link>,
  minimumRows: number,
  available = Infinity,
): Frame<Link> {
  // [LAW:dataflow-not-control-flow] exception: with no room in Claude's footer
  // there is no bound to clip to, so the frame is left to Claude. WebKit keeps the
  // full, scrollable menu either way.
  if (available < 1) return frame;
  // [LAW:one-source-of-truth] Claude is taken to clip its footer's bottom, which no
  // capture backs yet (.claude/memory/frames-and-lanes.md), so these are the rows it
  // shows of a taller frame on its own, and the ones WebKit shows of the same menu
  // before any scrolling.
  if (frame.rows.length > available)
    return { ...frame, rows: frame.rows.slice(0, available) };
  const extra = Math.min(available, minimumRows) - frame.rows.length;
  if (extra <= 0) return frame;
  const padding: Array<Row<Link>> = Array.from({ length: extra }, () => ({
    kind: "bar",
    runs: [{ text: ROW_MARK }],
  }));
  return { ...frame, rows: [...padding, ...frame.rows] };
}

// [LAW:one-source-of-truth] The row a pane shows its statusline from: the
// topmost line holding the row mark, which pads every cell of the bar, or `-`
// while the pane is in a mode and shows something else.
export const PRINTED_TOP = `#{?pane_in_mode,-,#{C:${ROW_MARK}}}`;

// [LAW:parse-dont-validate] tmux's C format numbers lines from 1, or returns
// zero for a miss: the top row from 0, or null for none shown.
export function printedTop(sample: string): number | null {
  const line = /^\d+$/.test(sample) ? Number(sample) : 0;
  return line === 0 ? null : line - 1;
}

// Where a statusline shows: the row it starts on, from 0, and how many rows
// Claude printed.
export interface PrintedRows {
  readonly top: number;
  readonly rows: number;
}

// [LAW:one-source-of-truth] The rows a statusline shows: from the top row a
// read finds, as many as the answer taken there printed. None without both.
export const printedRows = (
  top: number | null,
  printed: number,
): PrintedRows | null =>
  top === null || printed === 0 ? null : { top, rows: printed };
