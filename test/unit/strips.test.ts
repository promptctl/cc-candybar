// [LAW:behavior-not-structure] A session's bar is bounded by the rows Claude's
// pane and its strip hold together, wherever the strip stands in Claude's
// window, and by the least of them while the session stands in more than one.

import { splitOf, type Strip } from "../../src/daemon/strips";
import { TmuxColumn } from "../helpers/tmux-column";

const socket = "/fixture/tmux";
const strip = (claude: string, pane: string): Strip => ({
  source: { socket, server: 9, pane: claude },
  pane,
});
const read = (...columns: TmuxColumn[]) => ({
  serverPid: 9,
  panes: new Map(columns.flatMap((column) => [...column.geometry()])),
});

test("the split is what Claude's pane and its strip hold, the strip above or below it", () => {
  const below = new TmuxColumn([
    ["%1", 20],
    ["%2", 3],
  ]);
  const above = new TmuxColumn([
    ["%2", 3],
    ["%1", 20],
  ]);
  for (const column of [below, above])
    expect(splitOf([strip("%1", "%2")], () => read(column))).toBe(23);
});

test("a session standing in two strips is bounded by the lesser split", () => {
  const one = new TmuxColumn(
    [
      ["%1", 20],
      ["%2", 3],
    ],
    "@1",
  );
  const two = new TmuxColumn(
    [
      ["%3", 30],
      ["%4", 3],
    ],
    "@2",
  );
  const strips = [strip("%3", "%4"), strip("%1", "%2")];
  expect(splitOf(strips, () => read(one, two))).toBe(23);
});

test("no strip stands while none is assigned, its server is unread, or its window is zoomed", () => {
  const column = new TmuxColumn([
    ["%1", 20],
    ["%2", 3],
  ]);
  expect(splitOf([], () => read(column))).toBeUndefined();
  expect(splitOf([strip("%1", "%2")], () => null)).toBeUndefined();
  column.zoomed = true;
  expect(splitOf([strip("%1", "%2")], () => read(column))).toBeUndefined();
});
