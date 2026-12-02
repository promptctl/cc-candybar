import { logLines as linesOf } from "../../../src/daemon/log";
import { hostOf } from "../host";
import { logPath } from "../../../src/daemon/paths";
import { fieldsOf, valueOf } from "../../../src/utils/logfmt";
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

// Whether a log line is a click's event.
export const isClickEvent = (line: string): boolean =>
  line.includes("] click ");

// The click event a request's id names, which a TIMEOUT carries back, among the
// lines from `from` on: ids restart with each daemon, and a log outlives it.
export const clickEventOf = (
  lines: readonly string[],
  from: number,
  request: RequestId,
): string | undefined =>
  lines
    .slice(from)
    .find((l) => isClickEvent(l) && fieldsOf(l).get("req") === String(request));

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

// What the request waited for and its last draw still owed (`owed=`): the
// draw's own statement, the one thing the host's wait reads.
const owedBy = (event: string): string[] => listedBy(event, "owed");

// The values no request waits for: each draws pending on a first bar and lands
// through its owner's refresh, which that owner logs as `<source> refresh`.
const UNWAITED: ReadonlyArray<{
  readonly name: RegExp;
  readonly lands: string;
}> = [
  { name: /^git\.pr[A-Z]/, lands: "] pr refresh " },
  { name: /^today\./, lands: "] today refresh " },
];

// The log lines that land the values a render drew pending, when every one of
// them is a value no request waits for; none otherwise, since a render that
// drew any other value pending is the one the deadline or a bug explains.
export function owedLandings(event: string): readonly string[] {
  const pending = listedBy(event, "pending");
  const owed = pending.map(
    (name) => UNWAITED.find((u) => u.name.test(name))?.lands,
  );
  return owed.length > 0 && owed.every((l) => l !== undefined)
    ? [...new Set(owed as string[])]
    : [];
}

// A render event that drew any value pending: one with no `pending=` (a
// render that failed before its draw) drew none.
export const drewPending = (event: string): boolean =>
  listedBy(event, "pending").length > 0;

// An answered render whose values are still on their way: its draw owed a
// source, or drew only values no request waits for, pending. A value a run
// superseded is pending by design and owed to no one, so it is neither.
export const drewAwaitedPending = (event: string): boolean =>
  owedBy(event).length > 0 || owedLandings(event).length > 0;

// [LAW:one-source-of-truth] The answer `renderRequest` asks again after: one
// whose wait ended at the deadline with a source still owed, or that drew only
// values no request waits for. The retry loop decides with this.
export const retriedRender = (event: string): boolean =>
  (owedBy(event).length > 0 && fieldsOf(event).get("ended") === "deadline") ||
  (owedBy(event).length === 0 && owedLandings(event).length > 0);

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
