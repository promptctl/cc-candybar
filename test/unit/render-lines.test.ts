// The render helper's retry loop asks again after an answer by the predicate
// held here, reading the attempt whose answer its client took; a case reads a
// session's events that state a draw, whichever attempt wrote them. A render
// event says what its last draw still owed (`owed=`), how the request ended
// (`ended=`) and whether its client took the answer (`delivered=`).

import {
  answeredRenders,
  drawnRenders,
  drewAwaitedPending,
  owedLandings,
  retriedRender,
} from "../../scripts/lib/daemon/log";

const event = (fields: string): string =>
  `2026-11-02T00:00:00.000Z [info] render sid=s took=1ms ${fields}`;

describe("retriedRender", () => {
  test("an answer whose wait ended at its deadline with a source owed is asked again", () => {
    const line = event("timedOut=N ended=deadline owed=git pending=git");
    expect(retriedRender(line)).toBe(true);
  });

  test.each([
    ["nothing pending", "timedOut=N ended=settled owed=- pending=-"],
    [
      "only a source a run superseded pending",
      "timedOut=N ended=settled owed=- pending=plug sourcesPending=plug:superseded",
    ],
  ])("an answer with %s is the one kept", (_, fields) => {
    expect(retriedRender(event(fields))).toBe(false);
  });

  // The PR and today's day sums are the two values no request waits for, so
  // a first bar draws them pending whatever its wait did, and the answer is
  // asked again once the lookup that lands them is logged.
  test("an answer that drew only the PR and today pending is asked again after their refreshes", () => {
    const line = event(
      "timedOut=N ended=settled owed=- pending=git.prState,git.prUrl,today.cost",
    );
    expect(retriedRender(line)).toBe(true);
    expect(owedLandings(line)).toEqual(["] pr refresh ", "] today refresh "]);
  });

  test("an answer that drew another value pending beside the PR is asked again only at its deadline", () => {
    const owing = (ended: string) =>
      event(
        `timedOut=N ended=${ended} owed=git.sha pending=git.prState,git.sha`,
      );
    expect(owedLandings(owing("deadline"))).toEqual([]);
    expect(retriedRender(owing("deadline"))).toBe(true);
    expect(retriedRender(owing("stale"))).toBe(false);
  });

  test("an answer that owed a source and ended for any other cause is not retried but is pending", () => {
    // renderRequest fails on it rather than asking again.
    const line = event("timedOut=N ended=stalled owed=git pending=git");
    expect(drewAwaitedPending(line)).toBe(true);
    expect(retriedRender(line)).toBe(false);
  });
});

describe("a session's render events", () => {
  const rendered = (sid: string, fields: string): string =>
    `2026-11-02T00:00:00.000Z [info] render sid=${sid} took=1ms ${fields}`;
  // An attempt told TIMEOUT whose draw went on, one whose client left before
  // its draw, one asked again after, the one kept, and another session's.
  const timedOut = rendered(
    "s",
    "timedOut=Y outcome=abandoned delivered=N ended=deadline owed=git pending=git",
  );
  const undrawn = rendered("s", "timedOut=Y outcome=abandoned delivered=N drew=-");
  const retried = rendered(
    "s",
    "timedOut=N outcome=ok delivered=Y ended=deadline owed=git pending=git",
  );
  const kept = rendered("s", "timedOut=N outcome=ok delivered=Y ended=settled owed=- pending=-");
  const other = rendered("t", "timedOut=N outcome=ok delivered=Y ended=settled owed=- pending=-");
  const lines = [timedOut, undrawn, retried, kept, other];

  test("whose answer the client took are those it read, and no other session's", () => {
    expect(answeredRenders(lines, "s")).toEqual([retried, kept]);
  });

  // The attempt a client kept may go plainly against any attempt before it,
  // so the session's word may be an attempt it gave up on.
  test("that state a draw are every attempt's that reached one, and no other session's", () => {
    expect(drawnRenders(lines, "s")).toEqual([timedOut, retried, kept]);
  });
});
