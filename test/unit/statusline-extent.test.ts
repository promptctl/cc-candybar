// [LAW:behavior-not-structure] What Claude Code shows of a statusline, as the
// bar's surfaces rely on it: a row drawn at the usable width keeps its last
// cell, and a statusline of the usable rows keeps its last row, with the hint
// line under it (measured in src/utils/statusline-extent.ts).

import {
  applyClaudeCodeReserve,
  splitRowsOf,
  splitStatuslineRows,
  statuslineRows,
  statuslineShows,
} from "../../src/utils/statusline-extent";

describe("applyClaudeCodeReserve", () => {
  it("takes both of Claude Code's two-column margins off the raw width", () => {
    // Claude Code cut a 120-column terminal's rows at 116 cells.
    expect(applyClaudeCodeReserve(120)).toBe(116);
    expect(applyClaudeCodeReserve(200)).toBe(196);
  });

  it("never leaves a row under one cell", () => {
    expect(applyClaudeCodeReserve(4)).toBe(1);
    expect(applyClaudeCodeReserve(1)).toBe(1);
    expect(applyClaudeCodeReserve(0)).toBe(1);
  });
});

describe("statuslineRows", () => {
  it("is the fullscreen footer less the prompt box and the hint line", () => {
    // The footer measured floor(rows/2) - 1 rows at each of these heights;
    // the prompt box takes three of them and the hint line one.
    expect(statuslineRows(40)).toBe(15);
    expect(statuslineRows(31)).toBe(10);
    expect(statuslineRows(24)).toBe(7);
    expect(statuslineRows(16)).toBe(3);
  });

  it("keeps one row on a terminal too short for more", () => {
    expect(statuslineRows(10)).toBe(1);
    expect(statuslineRows(1)).toBe(1);
  });
});

describe("splitStatuslineRows", () => {
  const heights = Array.from({ length: 80 }, (_, i) => i + 1);

  it("leaves the pane room to show the statusline as tall as the strip", () => {
    for (const splitRows of heights) {
      const strip = splitStatuslineRows(splitRows);
      expect(strip).toBeLessThanOrEqual(statuslineRows(splitRows - strip));
    }
  });

  it("takes the most rows that still fit", () => {
    // One row more would outgrow the statusline beside it, or leave Claude's
    // pane none.
    for (const splitRows of heights) {
      const strip = splitStatuslineRows(splitRows);
      const pane = splitRows - strip - 1;
      expect(pane < 1 || strip + 1 > statuslineRows(pane)).toBe(true);
    }
  });

  it("leaves Claude's pane a row, and takes none where it could not", () => {
    expect(splitStatuslineRows(2)).toBe(1);
    expect(splitStatuslineRows(1)).toBe(0);
    expect(splitStatuslineRows(-1)).toBe(0);
  });

  it("settles where a bound read off the pane alone never does", () => {
    // With 42 rows shared, a strip of 10 leaves the pane 32 rows, whose
    // statusline shows 11, and a strip of 11 leaves 31, which shows 10: each
    // strip calls for the other.
    expect(statuslineRows(42 - 10)).toBe(11);
    expect(statuslineRows(42 - 11)).toBe(10);
    expect(splitStatuslineRows(42)).toBe(10);
  });
});

describe("splitRowsOf", () => {
  it("admits a whole number of rows that leaves each pane one", () => {
    expect(splitRowsOf(2)).toBe(2);
    expect(splitRowsOf(42)).toBe(42);
  });

  it("refuses any other count", () => {
    for (const rows of [1, 0, -3, 2.5, NaN, Infinity])
      expect(() => splitRowsOf(rows)).toThrow(RangeError);
  });
});

describe("statuslineShows", () => {
  it("is the terminal's statusline rows, or nothing while they were not measured", () => {
    expect(statuslineShows(40, undefined)).toBe(statuslineRows(40));
    expect(statuslineShows(undefined, undefined)).toBe(Infinity);
  });

  it("holds still at the split's bound while a strip takes rows from the pane", () => {
    // With 42 rows shared, Claude's pane shows 11 rows beside a 10-row strip
    // and 10 beside an 11-row one; the bound stays at 10 either way.
    const split = splitRowsOf(42);
    expect(statuslineShows(42 - 10, split)).toBe(10);
    expect(statuslineShows(42 - 11, split)).toBe(10);
    expect(statuslineShows(undefined, split)).toBe(10);
  });
});
