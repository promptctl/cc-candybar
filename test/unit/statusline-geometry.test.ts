// [LAW:behavior-not-structure] Claude Code's statusline rows, as measured
// against Claude Code 2.1.332 in fullscreen tmux: a footer of
// `floor(rows / 2) − 1` rows that the prompt box (3 rows) and the hint line
// (1 row) share with the statusline.

import { RichText } from "@promptctl/rich-js";
import { contextOf } from "../helpers/main-renderer";
import { CLAUDE_CODE_AGENT_ID } from "../../src/agents/claude-code";
import { composeBar } from "../../src/render/frame";
import {
  directStatusline,
  directWindowPid,
  markStatusline,
  reserveStatusline,
} from "../../src/render/printed-statusline";
import {
  paneSplitOf,
  splitStatuslineRows,
  statuslineBound,
  statuslineRows,
  stripRowsOf,
} from "../../src/render/statusline-geometry";

describe("statuslineRows", () => {
  it.each([
    [16, 3],
    [24, 7],
    [31, 10],
    [40, 15],
  ])("a %i-row terminal shows %i statusline rows", (rows, shown) => {
    expect(statuslineRows(rows)).toBe(shown);
  });

  // The prompt box and the hint line take a footer of 4 rows or fewer whole.
  it("shows none in a terminal too short to hold one beside the prompt box", () => {
    for (const rows of [0, 1, 5, 10, 11]) expect(statuslineRows(rows)).toBe(0);
    expect(statuslineRows(12)).toBe(1);
    expect(statuslineRows(14)).toBe(2);
  });
});

describe("splitStatuslineRows", () => {
  // The definition, searched from the top: the tallest strip no taller than
  // the statusline shown in the rows it leaves Claude's pane, which keeps a
  // row, and a row at least, since a strip is a pane.
  const tallestFitting = (split: number): number => {
    for (let strip = split - 1; strip > 1; strip--)
      if (strip <= statuslineRows(split - strip)) return strip;
    return 1;
  };

  it("is the tallest strip that fits beside its statusline, a row at least, for every split from 2 to 80 rows", () => {
    for (let rows = 2; rows <= 80; rows++) {
      const strip = splitStatuslineRows(paneSplitOf(rows));
      expect([rows, strip]).toEqual([rows, tallestFitting(rows)]);
      expect(strip).toBeLessThanOrEqual(
        Math.max(1, statuslineRows(rows - strip)),
      );
      expect(rows - strip).toBeGreaterThanOrEqual(1);
    }
  });

  it("gives a five-row strip to a split of 25 to 27 rows", () => {
    expect(splitStatuslineRows(paneSplitOf(24))).toBe(4);
    for (const rows of [25, 26, 27])
      expect(splitStatuslineRows(paneSplitOf(rows))).toBe(5);
    expect(splitStatuslineRows(paneSplitOf(28))).toBe(6);
  });

  it("refuses a split that leaves either pane no row", () => {
    for (const rows of [1, 0, -3, 2.5, NaN, Infinity])
      expect(() => paneSplitOf(rows)).toThrow(RangeError);
  });
});

describe("statuslineBound", () => {
  it("is the statusline's rows in the client's terminal while no strip bounds the bar", () => {
    expect(statuslineBound(40, undefined)).toBe(15);
  });

  it("is the rows the strips leave the bar, whatever the client's terminal measures", () => {
    // A strip trading rows with Claude's pane shortens the client's terminal
    // as it grows, and the bound still holds still.
    for (let termRows = 1; termRows < 39; termRows++)
      expect(statuslineBound(termRows, stripRowsOf(9))).toBe(9);
  });

  it("bounds nothing while neither is known", () => {
    expect(statuslineBound(undefined, undefined)).toBe(Infinity);
  });

  it("refuses strips' rows that are not a whole number", () => {
    for (const rows of [-1, 2.5, NaN, Infinity])
      expect(() => stripRowsOf(rows)).toThrow(RangeError);
  });
});

test("direct placement belongs to the local statusline client of this Claude process", () => {
  const request = contextOf("local");
  const sighting = {
    ...request.sighting,
    agent: CLAUDE_CODE_AGENT_ID,
    pid: 317,
  };
  const hints = {
    ...request.hints,
    tmux: null,
    ssh: false,
    parentPid: 317,
    client: undefined,
  };
  const pid = (override: Partial<typeof request.hints>) =>
    directWindowPid({ sighting, hints: { ...hints, ...override } });
  expect(pid({})).toBe(317);
  expect(pid({ ssh: true })).toBeUndefined();
  expect(pid({ parentPid: 318 })).toBeUndefined();
  expect(
    pid({ tmux: { socket: "/s", pane: "%7", server: 9, truecolor: null } }),
  ).toBeUndefined();
});

test.each(["poll", "juiced"] as const)(
  "direct %s edges survive ANSI encoding without moving the cells",
  (via) => {
    const pid = 97834;
    const tags = directStatusline(pid);
    const frame = {
      depth: "none",
      rows: [{ kind: "bar", runs: [{ text: " \ue0b0 bar" }] }],
      nextChange: Infinity,
      motion: "still",
      pending: [],
    } as const;
    const single = composeBar(markStatusline(frame, via, pid));
    const mark = via === "poll" ? tags.onePoll : tags.oneJuiced;
    expect(single).toContain(mark);
    expect(new RichText(single).cellLength).toBe(
      new RichText(composeBar(frame)).cellLength,
    );

    const tall = reserveStatusline<string>(frame, 9, 4);
    const printed = composeBar(markStatusline(tall, via, pid));
    expect(printed.split("\n")[0]).toContain(tags[via]);
    expect(printed.split("\n")[3]).toContain(tags.end);
    expect(printed.replace(tags[via], "").replace(tags.end, "")).toBe(
      composeBar(tall),
    );
    expect(printed).not.toContain(directStatusline(pid + 1).end);
  },
);
