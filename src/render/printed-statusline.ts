import { graphemes } from "@promptctl/rich-js";
import { CLAUDE_CODE_AGENT_ID } from "../agents/claude-code.js";
import { roleOf } from "../daemon/foundations/sighting-roles.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { paneHint } from "../tmux-hint.js";
import type { Frame, Row } from "./frame.js";

export const claudePane = ({ sighting, hints }: CheckedRenderRequest) =>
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

function marked(row: Row<string>, selector: string): Row<string> {
  const at = row.runs.findIndex((run) => /\S/u.test(run.text));
  if (at < 0) return row;
  const runs = [...row.runs];
  const run = runs[at]!;
  const offset = run.text.search(/\S/u);
  const cut = offset + graphemes(run.text.slice(offset))[0]!.length;
  runs[at] = {
    ...run,
    text: run.text.slice(0, cut) + selector + run.text.slice(cut),
  };
  return { ...row, runs };
}

export interface WindowSpace {
  readonly contentRows: number;
  readonly availableRows: number;
}

export function markStatusline(
  frame: Frame<string>,
  via: "poll" | "juiced",
  space?: WindowSpace,
): Frame<string> {
  // [LAW:single-enforcer] Keep all the native controls Claude can display.
  // A marker beyond the footer would leave the panel without an anchor.
  const rows = frame.rows.slice(0, space?.availableRows);
  if (space) {
    const count = Math.min(space.contentRows, space.availableRows);
    // Claude trims whitespace and drops empty lines. A braille blank
    // survives that trim and can carry the top marker.
    if (count > rows.length)
      rows.unshift(
        ...Array<Row<string>>(count - rows.length).fill({
          kind: "bar",
          runs: [{ text: "\u2800" }],
        }),
      );
  }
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
