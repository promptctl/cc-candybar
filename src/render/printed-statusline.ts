import { graphemes } from "@promptctl/rich-js";
import { CLAUDE_CODE_AGENT_ID } from "../agents/claude-code.js";
import { roleOf } from "../daemon/foundations/sighting-roles.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { paneHint, type TmuxHint } from "../tmux-hint.js";
import type { Frame, Row } from "./frame.js";

// [LAW:single-enforcer] The one predicate on which a Claude statusline is taken to
// print in a tmux pane. A frame's terminal parts, which the juiced marks use, take
// the pane from here. An answer also needs an ANSI encoding to print there, which
// the answer path checks, because a frame is drawn by its client.
export const claudePane = ({
  sighting,
  hints,
}: CheckedRenderRequest): TmuxHint | null =>
  sighting.agent === CLAUDE_CODE_AGENT_ID &&
  roleOf(hints.client ?? null) === "statusline"
    ? paneHint(hints.tmux)
    : null;

// [LAW:one-source-of-truth] Claude 2.1.332 removes leading zero-width text,
// reassigns link IDs and can truncate the right edge. Combining grapheme
// joiners on a printed cluster survive the encoder and tmux without taking
// a column. Their count marks the row and stays stable for still frames.
const joiner = "\u034f";
const poll = joiner.repeat(2),
  pushed = joiner.repeat(3),
  end = joiner.repeat(4);
const onePoll = joiner.repeat(5),
  onePush = joiner.repeat(6);

// A blank braille cell is the one visible cell Claude keeps when it trims an
// empty line, so it stands for a row that prints no text.
const BLANK = "⠀";

// [LAW:one-source-of-truth] Every edge row carries its marker the same way.
// The marker follows the row's first visible cell, because Claude drops leading
// zero-width text. A row whose text is all blank has its first cell written as
// the braille blank, which keeps the row's width and its run styles. Without
// that, a blank row at the footer's cut would carry no marker and tmux would
// find no end for the rows.
function marked(row: Row<string>, selector: string): Row<string> {
  const runs = [...row.runs];
  const at = runs.findIndex((run) => /\S/u.test(run.text));
  if (at >= 0) {
    const run = runs[at]!;
    const offset = run.text.search(/\S/u);
    const cut = offset + graphemes(run.text.slice(offset))[0]!.length;
    runs[at] = {
      ...run,
      text: run.text.slice(0, cut) + selector + run.text.slice(cut),
    };
    return { ...row, runs };
  }
  const first = runs.findIndex((run) => run.text.length > 0);
  // [LAW:dataflow-not-control-flow] exception: a row with no cell at all has no
  // head to write into, so the blank is a cell of its own. It is the one place a
  // row's width grows.
  if (first < 0) return { ...row, runs: [{ text: BLANK + selector }, ...runs] };
  const run = runs[first]!;
  const head = graphemes(run.text)[0]!;
  runs[first] = {
    ...run,
    text: BLANK + selector + run.text.slice(head.length),
  };
  return { ...row, runs };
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

const line = (...marks: string[]) =>
  "#{C/r:[^" + joiner + "](" + marks.join("|") + ")([^" + joiner + "]|$)}";
export const PRINTED_ROWS =
  "#{?pane_in_mode,-," +
  [
    line(poll, onePoll),
    line(pushed, onePush),
    line(end, onePoll, onePush),
  ].join(":") +
  "}";

export interface PrintedRows {
  readonly via: "poll" | "juiced";
  readonly top: number;
  readonly rows: number;
}

// [LAW:parse-dont-validate] tmux's C format numbers rows from 1, or
// returns zero for a miss. Missing or conflicting ends leave the ANSI
// statusline in charge of its own rows.
export function printedRows(sample: string): PrintedRows | null {
  const match = /^(\d+):(\d+):(\d+)$/.exec(sample);
  if (!match) return null;
  const p = Number(match[1]),
    j = Number(match[2]),
    last = Number(match[3]);
  if (Boolean(p) === Boolean(j)) return null;
  const first = p || j;
  if (!Number.isSafeInteger(last) || first > last) return null;
  return { via: p ? "poll" : "juiced", top: first - 1, rows: last - first + 1 };
}
