// [LAW:behavior-not-structure] What Claude Code shows of a statusline, as the
// bar's surfaces rely on it: a row drawn at the usable width keeps its last
// cell, and a statusline of the usable rows keeps its last row, with the hint
// line under it (measured in src/utils/statusline-extent.ts).

import {
  applyClaudeCodeReserve,
  splitStatuslineRows,
  statuslineRows,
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
    for (const shared of heights) {
      const strip = splitStatuslineRows(shared);
      expect(strip).toBeLessThanOrEqual(statuslineRows(shared - strip));
    }
  });

  it("takes the most rows that still fit", () => {
    for (const shared of heights) {
      const strip = splitStatuslineRows(shared);
      expect(strip + 1 > statuslineRows(shared - strip - 1)).toBe(true);
    }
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
