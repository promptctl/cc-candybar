// Which of a session's render events a case reads: the answer its client took,
// and every attempt that reached a draw. A render event carries the values its
// draw left pending (`pending=`) and whether its client took the answer
// (`delivered=`).

import {
  answeredRenders,
  drawnRenders,
  drewPending,
} from "../../scripts/lib/daemon/log";

describe("a session's render events", () => {
  const rendered = (sid: string, fields: string): string =>
    `2026-11-02T00:00:00.000Z [info] render sid=${sid} took=1ms ${fields}`;
  // An attempt whose client left before its draw, one whose answer was taken,
  // one that drew a value pending, and another session's.
  const undrawn = rendered("s", "outcome=abandoned delivered=N drew=-");
  const drewPendingAnswer = rendered(
    "s",
    "outcome=ok delivered=Y pending=git.sha",
  );
  const kept = rendered("s", "outcome=ok delivered=Y pending=-");
  const other = rendered("t", "outcome=ok delivered=Y pending=-");
  const lines = [undrawn, drewPendingAnswer, kept, other];

  test("whose answer the client took are those it read, and no other session's", () => {
    expect(answeredRenders(lines, "s")).toEqual([drewPendingAnswer, kept]);
  });

  test("that state a draw are every attempt's that reached one, and no other session's", () => {
    expect(drawnRenders(lines, "s")).toEqual([drewPendingAnswer, kept]);
  });

  test("drew a value pending when its record lists one, and nothing when it lists none", () => {
    expect(drewPending(drewPendingAnswer)).toBe(true);
    expect(drewPending(kept)).toBe(false);
  });
});
