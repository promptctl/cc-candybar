// [LAW:behavior-not-structure] The bar pane takes its frame's height only
// where that moves no rows but its own and Claude's pane's, so the bound the
// host reads off tmux holds still while it grows and shrinks. The fake tmux
// moves rows as tmux's layout cells do, so a resize that reaches a third pane
// or drags Claude's pane along fails here.

import { CLAUDE_STATUSLINE_FOOTER } from "../../src/agents/claude-code";
import { resizeBarPane } from "../../src/bar-pane/resize";
import { heldStrip, stripBound } from "../../src/daemon/strips";
import {
  TmuxWindow,
  columns,
  pane,
  rows,
  serverOf,
  type Cell,
} from "../helpers/tmux-window";
import { tmuxCall } from "../helpers/tmux-guard";

const own = { socket: "/fixture/tmux", server: 9, pane: "%4", truecolor: null };
const claude = "%1";

function fakeTmux(window: TmuxWindow) {
  return {
    launch: async (spec: { args: readonly string[] }) => {
      const { commands } = tmuxCall(spec.args);
      const lines = commands.map((command) => {
        const [name, ...words] = command;
        if (name === "display-message") {
          expect(words.slice(0, 2)).toEqual(["-p", "-t"]);
          return window.display(words[2]!, words[3]!);
        }
        expect([name, ...words.slice(0, 4)]).toEqual([
          "if-shell",
          "-F",
          "-t",
          own.pane,
          "#{==:#{window_zoomed_flag},0}",
        ]);
        const [, target, height] = /^resize-pane -t (%\d+) -y (\d+)$/.exec(
          words[4]!,
        )!;
        // The condition asserted above, against the window's zoom.
        if (!window.zoomed) window.resize(target!, Number(height));
        return "";
      });
      return {
        ok: true as const,
        stdout: lines.map((line) => line + "\n").join(""),
        stderr: "",
        exitCode: 0,
      };
    },
  };
}

const strip = {
  source: { socket: own.socket, server: 9, pane: claude },
  pane: own.pane,
};

// Resizes the bar pane to each height in turn, and reads after each whether
// the host would place it held, the bound the host would read, and every
// pane's height.
async function resizes(layout: Cell, heights: readonly number[]) {
  const window = new TmuxWindow(layout);
  const read = () => ({
    held: heldStrip(strip, serverOf(window)),
    panes: Object.fromEntries(
      [...window.panes().values()].map((p) => [p.pane, p.height]),
    ),
    bound: stripBound(
      [strip],
      () => serverOf(window),
      CLAUDE_STATUSLINE_FOOTER,
    ),
  });
  const before = read();
  const after = [];
  for (const height of heights) {
    const run = await resizeBarPane(fakeTmux(window), own, claude, height);
    expect(run).toMatchObject({ kind: "ok" });
    after.push(read());
  }
  return { before, after };
}

const HEIGHTS = [9, 3, 14, 1];

test.each([
  [
    "below Claude's pane, last in its column",
    rows(pane(claude, 30), pane(own.pane, 1)),
    null,
  ],
  [
    "below Claude's pane, above a pane tiled below it",
    rows(pane(claude, 30), pane(own.pane, 1), pane("%7", 10)),
    null,
  ],
  ["above Claude's pane", rows(pane(own.pane, 1), pane(claude, 30)), null],
  [
    "below the row Claude's pane shares with another",
    rows(columns(pane(claude, 30), pane("%7", 30)), pane(own.pane, 1)),
    "%7",
  ],
])(
  "a bar pane %s takes each height from Claude's pane alone, and its bound holds still",
  async (_, layout, sharing) => {
    const { before, after } = await resizes(layout, HEIGHTS);
    expect(before.bound).toBe(7);
    HEIGHTS.forEach((height, at) => {
      const { held, panes, bound } = after[at]!;
      expect([held, panes[own.pane], panes[claude]! + height, bound]).toEqual([
        false,
        height,
        31,
        7,
      ]);
      // A pane sharing Claude's row stands its height, and every other pane
      // keeps its rows.
      for (const [id, rows] of Object.entries(before.panes))
        if (id === sharing) expect(panes[id]).toBe(panes[claude]);
        else if (id !== own.pane && id !== claude) expect(panes[id]).toBe(rows);
    });
  },
);

test.each([
  [
    "below a pane between it and Claude's",
    rows(pane(claude, 30), pane("%7", 5), pane(own.pane, 3)),
    3,
  ],
  [
    "in Claude's row",
    rows(columns(pane(claude, 30), pane(own.pane, 30)), pane("%7", 10)),
    10,
  ],
  [
    "below a top-bottom cell around Claude's",
    rows(rows(pane("%7", 15), pane(claude, 14)), pane(own.pane, 10)),
    2,
  ],
  ["beside Claude's pane", columns(pane(claude, 40), pane(own.pane, 40)), 15],
])(
  "a bar pane %s keeps the rows it stands, as does every pane",
  async (_, layout, bound) => {
    const { before, after } = await resizes(layout, HEIGHTS);
    expect([before.held, before.bound]).toEqual([true, bound]);
    for (const read of after) expect(read).toEqual(before);
  },
);

test("a bar pane in a column apart from Claude's resizes itself, and Claude's pane keeps its rows", async () => {
  const { before, after } = await resizes(
    columns(
      rows(pane(claude, 20), pane("%7", 10)),
      rows(pane(own.pane, 3), pane("%8", 27)),
    ),
    HEIGHTS,
  );
  expect(before.bound).toBeUndefined();
  HEIGHTS.forEach((height, at) => {
    const { held, panes, bound } = after[at]!;
    expect([held, panes[own.pane], panes[claude], bound]).toEqual([
      false,
      height,
      20,
      undefined,
    ]);
  });
});

test("a zoomed window holds the bar pane, and keeps its panes as they are", async () => {
  const window = new TmuxWindow(rows(pane(claude, 30), pane(own.pane, 2)));
  window.zoomed = true;
  await resizeBarPane(fakeTmux(window), own, claude, 6);
  expect([
    heldStrip(strip, serverOf(window)),
    window.height(claude),
    window.height(own.pane),
  ]).toEqual([true, 30, 2]);
});
