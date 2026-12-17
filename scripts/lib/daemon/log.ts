import { logLines as linesOf } from "../../../src/daemon/log";
import { hostOf } from "../host";
import { logPath } from "../../../src/daemon/paths";
import { fieldsOf, valueOf } from "../../../src/utils/logfmt";
import type { LogLevel } from "../../../src/utils/logger";
import type { RequestId } from "../../../src/renderer-interface/interface";

// [LAW:no-ambient-temporal-coupling] The daemon writes its log off the event
// loop (src/daemon/log.ts), so a line a request logged can land just after the
// request is answered. A test reads the log once the lines it waits for are
// there, never once.
export function logLines(env: NodeJS.ProcessEnv): string[] {
  return linesOf(logPath(hostOf(env)));
}

// A session's render events, every attempt in log order.
export const renderEventsOf = (
  lines: readonly string[],
  sessionId: string,
): string[] =>
  lines.filter((l) => l.includes(`] render sid=${valueOf(sessionId)} `));

// [LAW:one-source-of-truth] Whether a log line is an event of one kind: the
// kind is the word after the line's level.
const isEvent = (kind: string, line: string): boolean =>
  line.includes(`] ${kind} `);

// Whether a log line is a click's event.
export const isClickEvent = (line: string): boolean => isEvent("click", line);

// [LAW:types-are-the-program] The levels from least to most severe. A level
// added to the log has no rank until it is given one here.
const SEVERITY: Readonly<Record<LogLevel, number>> = {
  info: 0,
  warn: 1,
  error: 2,
};
const isLevel = (word: string): word is LogLevel =>
  Object.hasOwn(SEVERITY, word);

// [LAW:one-source-of-truth] The level a log line was written at, as the log
// spells a line (`logLine`, src/daemon/log.ts): its stamp, then its level in
// brackets. A line that states none is not the first of its message: a
// message can span lines, as a stack does under the line that reports it.
const STAMPED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[(\w+)\] /;
function levelOf(line: string): LogLevel | undefined {
  const word = STAMPED.exec(line)?.[1];
  return word !== undefined && isLevel(word) ? word : undefined;
}

// The lines of every message logged at `floor` or above, in log order: each
// message whole, the lines under its first among them.
export function loggedAtOrAbove(
  floor: LogLevel,
  lines: readonly string[],
): string[] {
  let within = false;
  return lines.filter((line) => {
    const level = levelOf(line);
    within = level === undefined ? within : SEVERITY[level] >= SEVERITY[floor];
    return within;
  });
}

// [LAW:one-type-per-behavior] The event of one kind that a request's id names,
// which a TIMEOUT carries back, among the lines from `from` on: ids restart
// with each daemon, and a log outlives it. One finder for every kind whose
// event carries `req`, the kind being a value.
export const eventOfRequest = (
  kind: string,
  lines: readonly string[],
  from: number,
  request: RequestId,
): string | undefined =>
  lines
    .slice(from)
    .find(
      (l) => isEvent(kind, l) && fieldsOf(l).get("req") === String(request),
    );

// The click event a request's id names.
export const clickEventOf = (
  lines: readonly string[],
  from: number,
  request: RequestId,
): string | undefined => eventOfRequest("click", lines, from, request);

// [LAW:one-source-of-truth] A render event whose answer its client took, as
// the event says: a backstop's TIMEOUT or a client that left leaves an
// attempt whose answer no client read.
export const answeredRender = (line: string): boolean =>
  fieldsOf(line).get("delivered") === "Y";

// A render event that states a draw: a request that reached a frame carries
// that frame's record, `pending=` among it, and one that ended before its
// draw carries none.
export const drewRender = (line: string): boolean =>
  fieldsOf(line).has("pending");

// The names a render event lists under `name`, none for `-`.
const listedBy = (event: string, name: string): string[] =>
  (fieldsOf(event).get(name) ?? "-").split(",").filter((v) => v !== "-");

// A render event that drew any value pending: one with no `pending=` (a
// render that failed before its draw) drew none.
export const drewPending = (event: string): boolean =>
  listedBy(event, "pending").length > 0;

// A session's render events whose answer its client read, in log order: the
// retry loop's read of the attempt whose frame it holds.
export const answeredRenders = (
  lines: readonly string[],
  sessionId: string,
): string[] => renderEventsOf(lines, sessionId).filter(answeredRender);

// [LAW:one-source-of-truth] A session's render events that state a draw,
// every attempt's, in log order. A session's first render always writes its
// event, whichever attempt is judged first, and one that went plainly writes
// none, so the attempt a case's client kept may have gone plainly against an
// attempt it gave up on: one asked again after, or one told TIMEOUT. What an
// attempt drew pending, and its instant, are its own, so a case reads the
// kept draw's from the draw's record (test/helpers/renderers.ts).
export const drawnRenders = (
  lines: readonly string[],
  sessionId: string,
): string[] => renderEventsOf(lines, sessionId).filter(drewRender);
