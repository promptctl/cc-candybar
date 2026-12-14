// When a statusline client hangs up (src/daemon/foundations/request-deadline.ts):
// the instant the client states, read on the clock the connection's timer runs on.

import {
  clientEndsOf,
  parseClientDeadline,
} from "../../src/daemon/foundations/request-deadline";

// A request arriving at a wall-clock instant of 5_000_000 ms, read at 1010 ms
// on the monotonic clock.
const ARRIVAL = { epochMs: 5_000_000, monoMs: 1010 };

describe("when a statusline client hangs up", () => {
  test("a stated deadline is the monotonic instant it names", () => {
    expect(
      clientEndsOf({ kind: "stated", at: ARRIVAL.epochMs + 100 }, ARRIVAL),
    ).toBe(ARRIVAL.monoMs + 100);
  });

  test("a client that states no deadline has no end the daemon can read", () => {
    expect(clientEndsOf({ kind: "unstated" }, ARRIVAL)).toBeNull();
  });
});

describe("a request's deadline field", () => {
  test("absent is unstated: a client too old to state one", () => {
    expect(parseClientDeadline(undefined)).toEqual({ kind: "unstated" });
  });

  test("epoch milliseconds are stated", () => {
    expect(parseClientDeadline(5_000_150)).toEqual({
      kind: "stated",
      at: 5_000_150,
    });
  });

  test.each([["soon"], [1.5], [0], [-1], [null]])(
    "%p is refused, naming what was sent",
    (raw) => {
      expect(parseClientDeadline(raw)).toEqual({
        kind: "refused",
        problem: `request 'deadline' is not epoch milliseconds: ${JSON.stringify(raw)}`,
      });
    },
  );
});
