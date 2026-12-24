import { graphemes } from "@promptctl/rich-js";
import { CLAUDE_CODE_AGENT_ID } from "../agents/claude-code.js";
import { roleOf } from "../daemon/foundations/sighting-roles.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { tmuxPaneOf, type TmuxHint } from "../tmux-hint.js";
import type { Frame, Row } from "./frame.js";
import { ROW_MARKS } from "./row-marks.js";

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
// alike, so both always agree on whether the rows are marked and the frame
// carries its terminal parts. An answer also needs an ANSI encoding to print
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

// [LAW:one-source-of-truth] Each edge row carries one mark, which says
// which edge it is: the first row of a polled answer or a pushed one, the last
// row of either, or the one row of a single-row answer of either kind.
const { poll, pushed, end, onePoll, onePush } = ROW_MARKS;

// A blank braille cell is the one visible cell Claude keeps when it trims an
// empty line, so it stands for a row that prints no text.
const BLANK = "\u2800";

const visible = (cell: string) => /\S/u.test(cell);

// [LAW:one-source-of-truth] Every edge row carries its mark the same way.
// Claude trims spaces from both ends of a line, so the mark replaces the first
// space that has a visible cell on either side of it, which keeps the row's
// width, its link and its cell's style.
function marked(row: Row<string>, mark: string): Row<string> {
  const runs = headed(row.runs);
  const cells = runs.flatMap((run, at) =>
    graphemes(run.text).map((text) => ({ at, text })),
  );
  const first = cells.findIndex((cell) => visible(cell.text));
  const last = cells.findLastIndex((cell) => visible(cell.text));
  const slot = cells.findIndex(
    (cell, i) => i > first && i < last && cell.text === " ",
  );
  // [LAW:dataflow-not-control-flow] exception: a row with no space between
  // two visible cells has no blank to write the mark into, so the mark and a
  // braille blank after it are cells of their own after the first visible one.
  // It is the one place a row's width grows.
  const written = cells.flatMap((cell, i) =>
    i === slot
      ? [{ ...cell, text: mark }]
      : slot < 0 && i === first
        ? [cell, { ...cell, text: mark + BLANK }]
        : [cell],
  );
  return {
    ...row,
    runs: runs.map((run, at) => ({
      ...run,
      text: written
        .filter((cell) => cell.at === at)
        .map((cell) => cell.text)
        .join(""),
    })),
  };
}

// A row's runs with a visible cell to mark beside. A blank row's first cell is
// written as the braille blank, which keeps its width and its run styles;
// without it a blank row at the footer's cut would carry no mark and tmux would
// find no end for the rows.
function headed(runs: Row<string>["runs"]): Row<string>["runs"] {
  if (runs.some((run) => visible(run.text))) return runs;
  const first = runs.findIndex((run) => run.text.length > 0);
  // [LAW:dataflow-not-control-flow] exception: a row with no cell at all has no
  // head to write into, so the blank is a cell of its own.
  if (first < 0) return [{ text: BLANK }, ...runs];
  const run = runs[first]!;
  const head = graphemes(run.text)[0]!;
  return runs.map((r, at) =>
    at === first ? { ...r, text: BLANK + run.text.slice(head.length) } : r,
  );
}

// Claude trims empty lines. A blank braille cell survives trimming and
// carries the first edge marker, leaving the real bar anchored at the bottom.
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
    runs: [{ text: BLANK }],
  }));
  return { ...frame, rows: [...padding, ...frame.rows] };
}

export function markStatusline(
  frame: Frame<string>,
  via: "poll" | "juiced",
): Frame<string> {
  const rows = [...frame.rows];
  if (!rows.length) return frame;
  const first = via === "poll" ? poll : pushed;
  const single = via === "poll" ? onePoll : onePush;
  rows[0] = marked(rows[0]!, rows.length === 1 ? single : first);
  if (rows.length > 1) rows[rows.length - 1] = marked(rows.at(-1)!, end);
  return { ...frame, rows };
}

// [LAW:one-source-of-truth] The three lines a reading finds, in the order of a
// sample's fields: the first row of a polled answer, the first of a pushed
// one, and the last of either. tmux's search and the screen reader's marks
// both apply this table, so a pane and a terminal tab answer alike.
const LINES = [
  [poll, onePoll],
  [pushed, onePush],
  [end, onePoll, onePush],
] as const;

const line = (marks: readonly string[]) => "#{C/r:(" + marks.join("|") + ")}";
export const PRINTED_ROWS =
  "#{?pane_in_mode,-," + LINES.map(line).join(":") + "}";

// One mark a terminal shows: its grid row from the top, from 0, and the mark.
export interface ScreenMark {
  readonly row: number;
  readonly mark: string;
}

export interface PrintedRows {
  readonly via: "poll" | "juiced";
  readonly top: number;
  readonly rows: number;
}

// [LAW:single-enforcer] The rows between a statusline's first marked row and
// its last, from each line's first row (from 0, or null for none) in the order
// of LINES. Missing or conflicting ends leave the ANSI statusline in charge of
// its own rows. A pane's sample and a screen's runs both come here.
function rowsBetween([poll, pushed, last]: ReadonlyArray<
  number | null
>): PrintedRows | null {
  const first = poll ?? pushed;
  if (first == null || (poll != null && pushed != null)) return null;
  if (last == null || first > last) return null;
  const via = poll == null ? "juiced" : "poll";
  return { via, top: first, rows: last - first + 1 };
}

// [LAW:parse-dont-validate] tmux's C format numbers rows from 1, or
// returns zero for a miss.
export function printedRows(sample: string): PrintedRows | null {
  const match = /^(\d+):(\d+):(\d+)$/.exec(sample);
  if (!match) return null;
  return rowsBetween(
    match.slice(1).map((n) => (Number(n) === 0 ? null : Number(n) - 1)),
  );
}

// The rows a terminal's screen shows marked: each line's first row is the
// topmost of its marks. A row outside the grid stays as measured, for the
// placement to refuse.
export const printedRowsOfMarks = (
  shown: readonly ScreenMark[],
): PrintedRows | null =>
  rowsBetween(
    LINES.map((marks) => {
      const rows = shown
        .filter(({ mark }) => (marks as readonly string[]).includes(mark))
        .map(({ row }) => row);
      return rows.length ? Math.min(...rows) : null;
    }),
  );
