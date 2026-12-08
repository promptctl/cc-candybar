// [LAW:behavior-not-structure] The saturation judge, by what it raises for a
// run of renders: whether the line is crossed, and the counts it says.

import {
  Saturation,
  SATURATION_LINE,
  SATURATION_WINDOW,
  saturatedText,
  type RenderTiming,
  type Saturated,
} from "../../src/daemon/saturation";

const LATE: RenderTiming = { arrivedLate: true, hungUp: true };
const IN_TIME: RenderTiming = { arrivedLate: false, hungUp: false };
const HUNG_UP: RenderTiming = { arrivedLate: false, hungUp: true };

function judge(): {
  hear: (...renders: RenderTiming[]) => void;
  raised: Saturated[];
} {
  const raised: Saturated[] = [];
  const saturation = new Saturation((reading) => raised.push(reading));
  return {
    hear: (...renders) => renders.forEach((r) => saturation.heard(r)),
    raised,
  };
}

const times = (n: number, render: RenderTiming): RenderTiming[] =>
  Array.from({ length: n }, () => render);

describe("whether this machine is too busy to answer the bar", () => {
  test("late arrivals short of the line raise nothing", () => {
    const { hear, raised } = judge();
    hear(...times(SATURATION_LINE - 1, LATE), ...times(5, IN_TIME));
    expect(raised).toEqual([]);
  });

  test("the render that brings late arrivals to the line raises it, with what the window holds", () => {
    const { hear, raised } = judge();
    hear(...times(3, HUNG_UP), ...times(SATURATION_LINE, LATE));
    expect(raised).toEqual([
      {
        renders: 3 + SATURATION_LINE,
        late: SATURATION_LINE,
        hungUp: 3 + SATURATION_LINE,
      },
    ]);
  });

  test("every render heard while over the line raises it again", () => {
    const { hear, raised } = judge();
    hear(...times(SATURATION_LINE, LATE), IN_TIME, IN_TIME);
    expect(raised).toHaveLength(3);
  });

  // A slow daemon (a renderer warming up after a restart) makes clients hang
  // up on requests it read in time: that is no busy machine.
  test("hang-ups on requests that arrived in time never raise it", () => {
    const { hear, raised } = judge();
    hear(...times(SATURATION_WINDOW * 2, HUNG_UP));
    expect(raised).toEqual([]);
  });

  test("late arrivals the window has moved past no longer count", () => {
    const { hear, raised } = judge();
    hear(...times(SATURATION_LINE, LATE));
    raised.length = 0;
    // The window fills with renders in time, and each pushes out a late one.
    hear(...times(SATURATION_WINDOW - SATURATION_LINE, IN_TIME));
    expect(raised).toHaveLength(SATURATION_WINDOW - SATURATION_LINE);
    raised.length = 0;
    hear(IN_TIME, ...times(SATURATION_WINDOW, IN_TIME));
    expect(raised).toEqual([]);
  });

  test("late arrivals spread wider than the window never raise it", () => {
    const { hear, raised } = judge();
    const spread = [
      ...times(SATURATION_LINE - 1, LATE),
      ...times(SATURATION_WINDOW - SATURATION_LINE + 1, IN_TIME),
    ];
    hear(...spread, ...spread, ...spread);
    expect(raised).toEqual([]);
  });

  test("the warning says what was observed and what it means for the bar", () => {
    const text = saturatedText({ renders: 20, late: 14, hungUp: 1 }, 0);
    expect(text).toContain(
      "14 of the last 20 statusline requests reached the daemon after their client had stopped waiting",
    );
    expect(text).toContain(
      "1 answer went to a client that had already hung up",
    );
    expect(text).toContain("too busy");
    expect(saturatedText({ renders: 20, late: 14, hungUp: 9 }, 3)).toContain(
      "in time 3 more times: ",
    );
  });
});
