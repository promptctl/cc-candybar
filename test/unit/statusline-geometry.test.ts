// [LAW:behavior-not-structure] The statusline rows each agent shows, as
// measured in tmux. Claude Code 2.1.332, fullscreen: a footer of
// `floor(rows / 2) − 1` rows that the prompt box (3 rows) and the hint line
// (1 row) share with the statusline. Antigravity CLI 1.6.1: the statusline
// right below a 3-row prompt box, with nothing under it.

import { ANTIGRAVITY_AGENT_DEF } from "../../src/agents/antigravity";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { composeBar } from "../../src/render/frame";
import {
  markStatusline,
  PRINTED_ROWS,
  printedRowsOfMarks,
  printedRows,
  reserveStatusline,
  screenMarksOf,
} from "../../src/render/printed-statusline";
import { BLANK, ROW_MARKS } from "../../src/render/row-marks";
import {
  paneSplitOf,
  splitStatuslineRows,
  statuslineBound,
  statuslineRows,
  stripRowsOf,
} from "../../src/render/statusline-geometry";

const claude = CLAUDE_CODE_AGENT.statuslineFooter;
const antigravity = ANTIGRAVITY_AGENT_DEF.statuslineFooter;

describe("statuslineRows", () => {
  it.each([
    [16, 3],
    [24, 7],
    [31, 10],
    [40, 15],
  ])(
    "a %i-row terminal shows %i Claude Code statusline rows",
    (rows, shown) => {
      expect(statuslineRows(claude, rows)).toBe(shown);
    },
  );

  // The prompt box and the hint line take a footer of 4 rows or fewer whole.
  it("shows none in a terminal too short to hold one beside Claude Code's prompt box", () => {
    for (const rows of [0, 1, 5, 10, 11])
      expect(statuslineRows(claude, rows)).toBe(0);
    expect(statuslineRows(claude, 12)).toBe(1);
    expect(statuslineRows(claude, 14)).toBe(2);
  });

  // Captured: a statusline of exactly these rows stands under the whole
  // prompt box, and one row more pushes the prompt box's top divider off.
  it.each([
    [8, 5],
    [20, 17],
    [40, 37],
  ])(
    "a %i-row terminal shows %i Antigravity CLI statusline rows under its prompt box",
    (rows, shown) => {
      expect(statuslineRows(antigravity, rows)).toBe(shown);
    },
  );

  it("shows none in a terminal no taller than Antigravity CLI's prompt box", () => {
    for (const rows of [0, 1, 3])
      expect(statuslineRows(antigravity, rows)).toBe(0);
    expect(statuslineRows(antigravity, 4)).toBe(1);
  });
});

describe("splitStatuslineRows", () => {
  // The definition, searched from the top: the tallest strip no taller than
  // the statusline shown in the rows it leaves the agent's pane, which keeps
  // a row, and a row at least, since a strip is a pane.
  const tallestFitting = (footer: typeof claude, split: number): number => {
    for (let strip = split - 1; strip > 1; strip--)
      if (strip <= statuslineRows(footer, split - strip)) return strip;
    return 1;
  };

  it.each([
    ["Claude Code", claude],
    ["Antigravity CLI", antigravity],
  ])(
    "is the tallest strip that fits beside %s's statusline, a row at least, for every split from 2 to 80 rows",
    (_, footer) => {
      for (let rows = 2; rows <= 80; rows++) {
        const strip = splitStatuslineRows(footer, paneSplitOf(rows));
        expect([rows, strip]).toEqual([rows, tallestFitting(footer, rows)]);
        expect(strip).toBeLessThanOrEqual(
          Math.max(1, statuslineRows(footer, rows - strip)),
        );
        expect(rows - strip).toBeGreaterThanOrEqual(1);
      }
    },
  );

  it("gives a five-row strip beside Claude Code to a split of 25 to 27 rows", () => {
    expect(splitStatuslineRows(claude, paneSplitOf(24))).toBe(4);
    for (const rows of [25, 26, 27])
      expect(splitStatuslineRows(claude, paneSplitOf(rows))).toBe(5);
    expect(splitStatuslineRows(claude, paneSplitOf(28))).toBe(6);
  });

  it("gives a strip beside Antigravity CLI the rows its pane keeps under the prompt box", () => {
    // 25 rows: an 11-row strip leaves the pane 14, a prompt box and 11 under it.
    expect(splitStatuslineRows(antigravity, paneSplitOf(25))).toBe(11);
    expect(splitStatuslineRows(antigravity, paneSplitOf(26))).toBe(11);
  });

  it("refuses a split that leaves either pane no row", () => {
    for (const rows of [1, 0, -3, 2.5, NaN, Infinity])
      expect(() => paneSplitOf(rows)).toThrow(RangeError);
  });
});

describe("statuslineBound", () => {
  it("is the statusline's rows the agent shows in the client's terminal while no strip bounds the bar", () => {
    expect(statuslineBound(claude, 40, undefined)).toBe(15);
    expect(statuslineBound(antigravity, 40, undefined)).toBe(37);
  });

  it("is the rows the strips leave the bar, whatever the client's terminal measures", () => {
    // A strip trading rows with the agent's pane shortens the client's
    // terminal as it grows, and the bound still holds still.
    for (let termRows = 1; termRows < 39; termRows++)
      for (const footer of [claude, antigravity])
        expect(statuslineBound(footer, termRows, stripRowsOf(9))).toBe(9);
  });

  it("bounds nothing while neither is known", () => {
    expect(statuslineBound(claude, undefined, undefined)).toBe(Infinity);
  });

  it("refuses strips' rows that are not a whole number", () => {
    for (const rows of [-1, 2.5, NaN, Infinity])
      expect(() => stripRowsOf(rows)).toThrow(RangeError);
  });
});

// The row marks, and the printed lines that carry one: a mark with the
// braille blank after it.
const MARKS = Object.values(ROW_MARKS);
const MARK = `[${MARKS.join("")}]`;
const MARKED = new RegExp(`${MARK}.*${BLANK}`, "u");
const printedEdges = (lines: readonly string[]) =>
  lines.flatMap((line, i) => (MARKED.test(line) ? [i] : []));

// native rows, rows asked for, rows Claude's footer holds: blank rows above,
// and how many of the frame's own rows follow them.
test.each([
  [1, 3, 5, 2, 1],
  [3, 1, 5, 0, 3],
  [2, 0, 5, 0, 2],
  [1, 9, 3, 2, 1],
  [4, 4, 3, 0, 3],
  [4, 9, 3, 0, 3],
] as const)(
  "%i native rows asked to stand %i tall in a footer of %i get %i blank rows above the first %i of their own",
  (native, asked, footer, blank, kept) => {
    const rows = Array.from({ length: native }, (_, i) => ({
      kind: "bar" as const,
      runs: [{ text: "item" + i, link: "https://example.org/" + i }],
    }));
    const frame = {
      depth: "none",
      rows,
      nextChange: Infinity,
      motion: "still",
      pending: [],
    } as const;
    const reserved = reserveStatusline<string>(frame, asked, footer);
    // A blank row links nowhere: it only holds the top edge's marker.
    expect(reserved.rows.slice(0, blank)).toEqual(
      Array(blank).fill({ kind: "bar", runs: [{ text: "\u2800" }] }),
    );
    // Taken to be true, not captured yet: Claude clips its footer's bottom, so its own
    // first rows are the ones kept (.claude/memory/frames-and-lanes.md).
    expect(reserved.rows.slice(blank)).toEqual(rows.slice(0, kept));
    const printed = composeBar(markStatusline(reserved, "poll"))
      .trimEnd()
      .split("\n");
    expect(printed).toHaveLength(blank + kept);
    // Both edges stay inside the footer, where a follower can find them.
    expect(printedEdges(printed)).toEqual([0, blank + kept - 1]);
  },
);

// [LAW:no-silent-failure] A blank row at either edge still carries its marker,
// so tmux finds both edges. The footer's cut lands on an interior row, which
// can be blank, and an unmarked edge hides the window with no warning.
test("a blank row at either edge carries its marker", () => {
  const row = (text: string) => ({ kind: "bar" as const, runs: [{ text }] });
  const frame = (rows: Array<ReturnType<typeof row>>) =>
    ({
      depth: "none",
      rows,
      nextChange: Infinity,
      motion: "still",
      pending: [],
    }) as const;
  // The footer keeps the first two of three rows, and the second is the blank cut.
  const cut = reserveStatusline<string>(
    frame([row("menu"), row("   "), row("more")]),
    2,
    2,
  );
  expect(
    printedEdges(composeBar(markStatusline(cut, "poll")).trimEnd().split("\n")),
  ).toEqual([0, 1]);
  // A menu whose first row is blank, with room for every row.
  const top = reserveStatusline<string>(
    frame([row("   "), row("menu")]),
    0,
    Infinity,
  );
  expect(
    printedEdges(composeBar(markStatusline(top, "poll")).trimEnd().split("\n")),
  ).toEqual([0, 1]);
  // A row with no text at all has no cell to mark, so its marker takes a cell of its own.
  const empty = reserveStatusline<string>(
    frame([row(""), row("menu")]),
    0,
    Infinity,
  );
  expect(
    printedEdges(
      composeBar(markStatusline(empty, "poll")).trimEnd().split("\n"),
    ),
  ).toEqual([0, 1]);
});

test("a footer with no room for a statusline leaves the frame to Claude", () => {
  const frame = {
    depth: "none",
    rows: [{ kind: "bar", runs: [{ text: "bar" }] }],
    nextChange: Infinity,
    motion: "still",
    pending: [],
  } as const;
  expect(reserveStatusline<string>(frame, 4, 0)).toBe(frame);
});

// The escapes a composed bar carries, which tmux's search never sees: SGR and
// OSC 8 links.
const ESC = String.fromCharCode(0x1b),
  BEL = String.fromCharCode(0x07);
const ESCAPES = new RegExp(
  `${ESC}\\[[0-9;:]*m|${ESC}\\][^${BEL}${ESC}]*(${BEL}|${ESC}\\\\)`,
  "g",
);
// tmux's `C/r` search over a pane's text, as PRINTED_ROWS asks it: the line,
// numbered from 1, of the first match of each pattern, or 0.
const sample = (lines: readonly string[]) => {
  const text = lines.map((line) => line.replace(ESCAPES, ""));
  return [...PRINTED_ROWS.matchAll(/#\{C\/r:([^}]*)\}/g)]
    .map(([, pattern]) => {
      const re = new RegExp(pattern!, "u");
      return text.findIndex((line) => re.test(line)) + 1;
    })
    .join(":");
};

const linked = (count: number) =>
  ({
    depth: "none",
    rows: Array.from({ length: count }, (_, i) => ({
      kind: "bar" as const,
      runs: [
        { text: "model " + i, link: "https://example.org/" + i },
        { text: " · cost" },
      ],
    })),
    nextChange: Infinity,
    motion: "still",
    pending: [],
  }) as const;

// [LAW:single-enforcer] The rows a read finds are the rows the answer
// printed, which is the count a take records, so ownership can compare them.
test.each([1, 3])(
  "a %i-row answer reads back from the pane as that many rows",
  (count) => {
    const lines = composeBar(markStatusline(linked(count), "poll"))
      .trimEnd()
      .split("\n");
    expect(printedRows(sample(lines))).toEqual({
      via: "poll",
      top: 0,
      rows: count,
    });
  },
);

// The window helper's read of a terminal's screen: on each visible row, the
// first mark with the braille blank after it, by row from 0, named as the host
// names them.
const marksOn = (lines: readonly string[]) => {
  const read = screenMarksOf(
    lines.flatMap((line, row) => {
      const cells = [...line.replace(ESCAPES, "")];
      const blank = cells.lastIndexOf(BLANK);
      const mark = cells
        .slice(0, Math.max(blank, 0))
        .find((cell) => (MARKS as readonly string[]).includes(cell));
      return mark ? [{ row, mark }] : [];
    }),
  );
  if (read.kind === "failed") throw new Error(read.reason);
  return read.marks;
};

// [LAW:one-source-of-truth] A terminal's screen and a tmux pane are read for
// the same marks, so both readers find the same rows in every answer.
test.each([1, 3])(
  "a %i-row answer reads back from a terminal's screen as tmux reads it",
  (count) => {
    const lines = composeBar(markStatusline(linked(count), "poll"))
      .trimEnd()
      .split("\n");
    const above = ["$ claude", "> fix the build"];
    const screen = [...above, ...lines];
    expect(printedRowsOfMarks(marksOn(screen))).toEqual(
      printedRows(sample(screen)),
    );
    expect(printedRowsOfMarks(marksOn(screen))).toEqual({
      via: "poll",
      top: above.length,
      rows: count,
    });
    // A screen whose footer was clipped finds no rows, as tmux finds none.
    const clipped = screen.slice(0, -1);
    expect(printedRows(sample(clipped))).toBeNull();
    expect(printedRowsOfMarks(marksOn(clipped))).toBeNull();
  },
);

test("a footer Claude clips at the bottom loses its end, and no rows are read", () => {
  const lines = composeBar(markStatusline(linked(3), "poll"))
    .trimEnd()
    .split("\n");
  expect(printedRows(sample(lines.slice(0, 2)))).toBeNull();
});

// A mark and its blank take the places of two spaces after a row's first
// visible cell, so the native statusline keeps every cell's width and every
// link it had, and Claude, which trims spaces at either end of a line, keeps
// both.
test("marking a row with two spaces changes no visible cell or link", () => {
  const frame = linked(3);
  expect(composeBar(frame)).toContain("https://example.org/2");
  const marked = composeBar(markStatusline(frame, "poll"));
  expect(marked.replace(new RegExp(`${MARK}|${BLANK}`, "gu"), " ")).toBe(
    composeBar(frame),
  );
});

// [LAW:types-are-the-program] Prose holds typographic spaces and never the
// braille blank, so text on the screen that is not the bar's own moves no row.
test("a typographic space elsewhere on the screen is not read as a mark", () => {
  const lines = composeBar(markStatusline(linked(3), "poll"))
    .trimEnd()
    .split("\n");
  const above = [
    `pasted${ROW_MARKS.poll}from a typeset${ROW_MARKS.end}page`,
    `a reply with an em${ROW_MARKS.pushed}space`,
  ];
  const screen = [...above, ...lines];
  const rows = { via: "poll", top: above.length, rows: 3 };
  expect(printedRows(sample(screen))).toEqual(rows);
  expect(printedRowsOfMarks(marksOn(screen))).toEqual(rows);
});

// [LAW:no-silent-failure] Claude cuts an over-wide line's right end, and a
// mark counts only with its blank, so both sit where a cut cannot reach.
test("a marked row Claude cuts at its right end is still read", () => {
  const lines = composeBar(markStatusline(linked(3), "poll"))
    .trimEnd()
    .split("\n")
    .map((line) => line.replace(ESCAPES, ""));
  const cut = lines.map((line) => [...line].slice(0, -5).join(""));
  const rows = { via: "poll", top: 0, rows: 3 };
  expect(printedRows(sample(cut))).toEqual(rows);
  expect(printedRowsOfMarks(marksOn(cut))).toEqual(rows);
});

// [LAW:single-enforcer] A mark in the bar's own text (a branch, a title)
// prints as a plain space, so every mark on Claude's rows is one the host put
// there.
test("a mark in the bar's own text prints as a space", () => {
  const frame = {
    depth: "none",
    rows: [
      { kind: "bar" as const, runs: [{ text: `a${ROW_MARKS.pushed}b c d` }] },
      { kind: "bar" as const, runs: [{ text: `x${ROW_MARKS.end}y${BLANK}` }] },
      { kind: "bar" as const, runs: [{ text: "end of the bar" }] },
    ],
    nextChange: Infinity,
    motion: "still",
    pending: [],
  } as const;
  const lines = composeBar(markStatusline(frame, "poll")).trimEnd().split("\n");
  expect(lines[1]).toBe(`x y${BLANK}`);
  expect(printedRows(sample(lines))).toEqual({ via: "poll", top: 0, rows: 3 });
});

// Each kind of edge has its own mark, and no mark is the blank that seals it.
test("every row mark is its own, and none is the blank", () => {
  expect(new Set([...MARKS, BLANK]).size).toBe(MARKS.length + 1);
});

// A row with fewer than two spaces after its first visible cell gains the
// cells its mark and blank need, after its last space or its first visible
// cell, so Claude's trim of the line's ends leaves both standing.
test.each([
  ["abc", "a", "\u2800bc"],
  ["a", "a", "\u2800"],
  ["abc d", "abc", "\u2800d"],
  ["  a  ", "  a", "\u2800"],
])("a row of %j is marked inside its visible cells", (text, before, after) => {
  const frame = {
    depth: "none",
    rows: [{ kind: "bar" as const, runs: [{ text }] }],
    nextChange: Infinity,
    motion: "still",
    pending: [],
  } as const;
  const [row] = markStatusline(frame, "poll").rows;
  expect(row!.runs.map((run) => run.text).join("")).toBe(
    before + ROW_MARKS.onePoll + after,
  );
});
