import { graphemes } from "@promptctl/rich-js";
import { CLAUDE_CODE_AGENT_ID } from "../agents/claude-code.js";
import { roleOf } from "../daemon/foundations/sighting-roles.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { paneHint } from "../tmux-hint.js";
import type { Frame, Row } from "./frame.js";

type Source = Pick<CheckedRenderRequest, "sighting" | "hints">;
const claudeStatusline = ({ sighting, hints }: Source) =>
  sighting.agent === CLAUDE_CODE_AGENT_ID &&
  roleOf(hints.client ?? null) === "statusline";

export const inClaudePane = (source: Source) =>
  claudeStatusline(source) && paneHint(source.hints.tmux) !== null;

// The statusline client reports its own parent. A renderer, the host's
// environment and a second conversation in the same cwd cannot identify it.
export function directWindowPid(source: Source): number | undefined {
  const { sighting, hints } = source;
  return claudeStatusline(source) &&
    hints.tmux === null &&
    !hints.ssh &&
    sighting.pid &&
    sighting.pid === hints.parentPid
    ? sighting.pid
    : undefined;
}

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

// [LAW:one-source-of-truth] Accessibility sees all the terminal's windows.
// Tag each edge with the same process identity as the placement request.
// The ANSI encoder removes variation selectors. These invisible combining
// marks survive it and Claude together on one cluster. Twelve base-three
// digits distinguish five edge roles for each five-digit process ID.
export function directStatusline(pid: number) {
  const alphabet = [joiner, "\u17b4", "\u17b5"];
  const edge = (role: number) =>
    joiner +
    Array.from(
      (pid * 5 + role).toString(3).padStart(12, "0"),
      (d) => alphabet[Number(d)],
    ).join("");
  return {
    pid,
    poll: edge(0),
    juiced: edge(1),
    end: edge(2),
    onePoll: edge(3),
    oneJuiced: edge(4),
  };
}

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

// Claude trims empty lines. A blank braille cell survives trimming and
// carries the first edge marker, leaving the real bar anchored at the bottom.
export function reserveStatusline<Link>(
  frame: Frame<Link>,
  minimumRows: number,
  available = Infinity,
): Frame<Link> {
  // Keep both markers inside Claude's footer even if the native menu alone
  // would overflow it. WebKit retains the full, scrollable menu.
  if (available < 1) return frame;
  if (frame.rows.length > available)
    return { ...frame, rows: frame.rows.slice(-available) };
  const extra = Math.min(available, minimumRows) - frame.rows.length;
  if (extra <= 0) return frame;
  const padding: Array<Row<Link>> = Array.from({ length: extra }, () => ({
    kind: "bar",
    runs: [{ text: "\u2800" }],
  }));
  return { ...frame, rows: [...padding, ...frame.rows] };
}

export function markStatusline(
  frame: Frame<string>,
  via: "poll" | "juiced",
  pid?: number,
): Frame<string> {
  const rows = [...frame.rows];
  if (!rows.length) return frame;
  const marks =
    pid === undefined
      ? { poll, juiced: pushed, end, onePoll, oneJuiced: onePush }
      : directStatusline(pid);
  const first = marks[via];
  const single = via === "poll" ? marks.onePoll : marks.oneJuiced;
  rows[0] = marked(rows[0]!, rows.length === 1 ? single : first);
  if (rows.length > 1) rows[rows.length - 1] = marked(rows.at(-1)!, marks.end);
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
