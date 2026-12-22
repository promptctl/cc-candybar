// [LAW:behavior-not-structure] A session's bar is bounded by the rows its
// strips leave it: the tallest strip a trade with Claude's pane leaves room
// for, or a held strip's own rows, no more than Claude Code shows beside it;
// the least of them while the session stands in more than one.

import { ANTIGRAVITY_AGENT_DEF } from "../../src/agents/antigravity";
import { CLAUDE_STATUSLINE_FOOTER } from "../../src/agents/claude-code";
import { heldStrip, stripBound, type Strip } from "../../src/daemon/strips";
import {
  TmuxWindow,
  columns,
  pane,
  rows,
  serverOf,
} from "../helpers/tmux-window";

const socket = "/fixture/tmux";
const strip = (claude: string, own: string): Strip => ({
  source: { socket, server: 9, pane: claude },
  pane: own,
});

test.each([
  // 23 rows traded: the tallest strip leaving Claude's pane a statusline as
  // tall stands 4 rows.
  ["right below Claude's pane", rows(pane("%1", 20), pane("%2", 3)), 4],
  ["right above Claude's pane", rows(pane("%2", 3), pane("%1", 20)), 4],
  [
    "below the row Claude's pane shares",
    rows(columns(pane("%1", 20), pane("%3", 20)), pane("%2", 3)),
    4,
  ],
  // Held: its own 3 rows, beside the 10 Claude Code shows in a 30-row pane.
  [
    "below a pane between",
    rows(pane("%1", 30), pane("%3", 5), pane("%2", 3)),
    3,
  ],
  [
    "in Claude's row",
    rows(columns(pane("%1", 30), pane("%2", 30)), pane("%3", 10)),
    10,
  ],
  ["beside Claude's pane", columns(pane("%1", 40), pane("%2", 40)), 15],
  // Apart: Claude's pane keeps its rows, which bound the bar as the client
  // measures them.
  [
    "in a column apart from Claude's",
    columns(
      rows(pane("%1", 20), pane("%3", 10)),
      rows(pane("%2", 3), pane("%4", 27)),
    ),
    undefined,
  ],
])("a strip standing %s leaves the bar %s rows", (_, layout, bound) => {
  const window = new TmuxWindow(layout);
  expect(
    stripBound(
      [strip("%1", "%2")],
      () => serverOf(window),
      CLAUDE_STATUSLINE_FOOTER,
    ),
  ).toBe(bound);
});

// Beside Antigravity CLI the same strips leave the bar the rows its pane
// shows under the prompt box.
test.each([
  // 23 rows traded: a 10-row strip leaves the pane 13, a prompt box and 10.
  ["right below its pane", rows(pane("%1", 20), pane("%2", 3)), 10],
  // Held: the 37 rows a 40-row pane shows, beside a strip 40 rows tall.
  ["beside its pane", columns(pane("%1", 40), pane("%2", 40)), 37],
])(
  "a strip standing %s beside Antigravity CLI leaves the bar %s rows",
  (_, layout, bound) => {
    const window = new TmuxWindow(layout);
    expect(
      stripBound(
        [strip("%1", "%2")],
        () => serverOf(window),
        ANTIGRAVITY_AGENT_DEF.statuslineFooter,
      ),
    ).toBe(bound);
  },
);

test("a session standing in two strips is bounded by the lesser", () => {
  const one = new TmuxWindow(rows(pane("%1", 20), pane("%2", 3)), "@1");
  const two = new TmuxWindow(rows(pane("%3", 40), pane("%4", 3)), "@2");
  const strips = [strip("%3", "%4"), strip("%1", "%2")];
  expect(
    stripBound(strips, () => serverOf(one, two), CLAUDE_STATUSLINE_FOOTER),
  ).toBe(4);
});

test("no strip bounds the bar while none is assigned or its server is unread", () => {
  const window = new TmuxWindow(rows(pane("%1", 20), pane("%2", 3)));
  expect(
    stripBound([], () => serverOf(window), CLAUDE_STATUSLINE_FOOTER),
  ).toBeUndefined();
  expect(
    stripBound([strip("%1", "%2")], () => null, CLAUDE_STATUSLINE_FOOTER),
  ).toBeUndefined();
});

test("a strip is resized only where the host read a layout that lets it be", () => {
  const trades = new TmuxWindow(rows(pane("%1", 20), pane("%2", 3)));
  const between = new TmuxWindow(
    rows(pane("%1", 20), pane("%3", 5), pane("%2", 3)),
  );
  expect(
    [serverOf(trades), serverOf(between), null].map((read) =>
      heldStrip(strip("%1", "%2"), read),
    ),
  ).toEqual([false, true, true]);
});
