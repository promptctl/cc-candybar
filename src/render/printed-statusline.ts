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

// The last consecutive run of marked rows. It can include an adjacent
// transcript copy, or be shorter than the footer if it is clipped.
export interface MarkedRows {
  readonly bottom: number;
  readonly count: number;
}

export function markedRows(lines: readonly string[]): MarkedRows | null {
  const bottom = lines.findLastIndex((line) => line.includes(ROW_MARK));
  if (bottom < 0) return null;
  let first = bottom;
  while (first > 0 && lines[first - 1]!.includes(ROW_MARK)) first--;
  return { bottom, count: bottom + 1 - first };
}

// Where a statusline shows: the row it starts on, from 0, and how many rows
// Claude printed.
export interface PrintedRows {
  readonly top: number;
  readonly rows: number;
}

// [LAW:one-source-of-truth] Both readers locate the final marked cell.
// Only the answer taken at this site says how far up the footer extends.
export const printedRows = (
  marked: MarkedRows | null,
  printed: number,
): PrintedRows | null =>
  marked === null || printed === 0 || marked.count < printed
    ? null
    : { top: marked.bottom + 1 - printed, rows: printed };
