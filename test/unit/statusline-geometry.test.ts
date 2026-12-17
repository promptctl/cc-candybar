// [LAW:behavior-not-structure] Claude Code's statusline rows, as measured
// against Claude Code 2.1.332 in fullscreen tmux: a footer of
// `floor(rows / 2) − 1` rows that the prompt box (3 rows) and the hint line
// (1 row) share with the statusline.

import {
  paneSplitOf,
  splitStatuslineRows,
  statuslineBound,
  statuslinePlace,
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

describe("statuslinePlace", () => {
  // A 40-row pane ends in the hint line on its last row (39), with a two-row
  // statusline right above it and the prompt box above that.
  it("stands right above the hint line on the terminal's last row", () => {
    expect(statuslinePlace(40, 2)).toEqual({ top: 37, rows: 2 });
    expect(statuslinePlace(24, 1)).toEqual({ top: 22, rows: 1 });
  });

  // Past the rows it shows, the statusline's top row stays where the
  // footer's prompt box ends: Claude Code cuts the rest from the bottom.
  it("is cut to the rows Claude Code shows", () => {
    expect(statuslinePlace(24, 50)).toEqual({ top: 16, rows: 7 });
    expect(statuslinePlace(40, 15)).toEqual(statuslinePlace(40, 99));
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
