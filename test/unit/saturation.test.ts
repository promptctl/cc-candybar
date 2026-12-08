// [LAW:behavior-not-structure] The saturation judge, by what it raises for a
// run of statusline requests: whether the threshold is crossed, and the counts
// it says.

import {
  Saturation,
  SATURATION_SPAN_MS,
  SATURATION_THRESHOLD,
  SATURATION_WINDOW,
  saturatedText,
  type Saturated,
} from "../../src/daemon/saturation";
import type { Lateness } from "../../src/daemon/foundations/request-deadline";

type Sample = readonly [Lateness, hungUp: boolean];
const LATE: Sample = ["late", true];
const IN_TIME: Sample = ["in-time", false];
const HUNG_UP: Sample = ["in-time", true];
const UNREAD: Sample = ["unknown", true];

function judge(): {
  // Each request heard at `at` on the monotonic clock.
  hear: (at: number, ...samples: Sample[]) => void;
  raised: Saturated[];
} {
  const raised: Saturated[] = [];
  const saturation = new Saturation((reading) => raised.push(reading));
  return {
    hear: (at, ...samples) =>
      samples.forEach(([lateness, hungUp]) =>
        saturation.heard(at, lateness, hungUp),
      ),
    raised,
  };
}

const times = (n: number, sample: Sample): Sample[] =>
  Array.from({ length: n }, () => sample);

describe("whether statusline requests are read too late to answer the bar", () => {
  test("late requests short of the threshold raise nothing", () => {
    const { hear, raised } = judge();
    hear(0, ...times(SATURATION_THRESHOLD - 1, LATE), ...times(5, IN_TIME));
    expect(raised).toEqual([]);
  });

  test("the request that brings late ones to the threshold raises it, with what the window holds", () => {
    const { hear, raised } = judge();
    hear(0, ...times(3, HUNG_UP), ...times(SATURATION_THRESHOLD, LATE));
    expect(raised).toEqual([
      {
        requests: 3 + SATURATION_THRESHOLD,
        late: SATURATION_THRESHOLD,
        hungUp: 3 + SATURATION_THRESHOLD,
      },
    ]);
  });

  // A recurrence is one more late request, so its count says how many came
  // late, and a stretch read in time lets the warning's hold run out.
  test("each late request heard while over the threshold raises it again, and one read in time does not", () => {
    const { hear, raised } = judge();
    hear(0, ...times(SATURATION_THRESHOLD, LATE), IN_TIME, LATE, IN_TIME);
    expect(raised).toHaveLength(2);
  });

  // A slow render (a renderer warming up after a restart) makes clients hang
  // up on requests read in time: that is no request held up before the daemon
  // began on it.
  test("hang-ups on requests read in time never raise it", () => {
    const { hear, raised } = judge();
    hear(0, ...times(SATURATION_WINDOW * 2, HUNG_UP));
    expect(raised).toEqual([]);
  });

  test("late requests the window has moved past no longer count", () => {
    const { hear, raised } = judge();
    hear(0, ...times(SATURATION_THRESHOLD, LATE));
    raised.length = 0;
    // The window fills with requests in time, and each pushes out a late
    // one, so the next late request is short of the threshold.
    hear(0, ...times(SATURATION_WINDOW - SATURATION_THRESHOLD + 1, IN_TIME));
    hear(0, LATE);
    expect(raised).toEqual([]);
  });

  test("late requests spread wider than the window never raise it", () => {
    const { hear, raised } = judge();
    const spread = [
      ...times(SATURATION_THRESHOLD - 1, LATE),
      ...times(SATURATION_WINDOW - SATURATION_THRESHOLD + 1, IN_TIME),
    ];
    hear(0, ...spread, ...spread, ...spread);
    expect(raised).toEqual([]);
  });

  test("a bar idle since a busy stretch is not judged on it", () => {
    const { hear, raised } = judge();
    hear(0, ...times(SATURATION_THRESHOLD, LATE));
    raised.length = 0;
    hear(SATURATION_SPAN_MS - 1, LATE);
    expect(raised).toHaveLength(1);
    raised.length = 0;
    hear(SATURATION_SPAN_MS, LATE);
    expect(raised).toEqual([]);
  });

  test("a request whose deadline was never read takes no place in the window", () => {
    const { hear, raised } = judge();
    hear(
      0,
      ...times(SATURATION_THRESHOLD - 1, LATE),
      ...times(SATURATION_WINDOW, UNREAD),
      LATE,
    );
    expect(raised).toEqual([
      {
        requests: SATURATION_THRESHOLD,
        late: SATURATION_THRESHOLD,
        hungUp: SATURATION_THRESHOLD,
      },
    ]);
  });

  test("the warning says what was observed and what it means for the bar", () => {
    const text = saturatedText({ requests: 20, late: 14, hungUp: 1 }, 0);
    expect(text).toContain(
      "14 of the last 20 reached the daemon after their client had stopped waiting",
    );
    expect(text).toContain(
      "1 answer went to a client that had already hung up",
    );
    expect(text).toContain("or by the daemon's own work");
    expect(saturatedText({ requests: 20, late: 14, hungUp: 9 }, 3)).toContain(
      "read too late 3 more times: ",
    );
  });
});
