// [LAW:behavior-not-structure] The bar pane takes its frame's height. While
// it is the pane right below Claude's in its column, the rows the two divide
// hold still whatever is tiled below, so the bound they set holds still too.
// The fake tmux moves rows as tmux does, so a resize of the bar pane itself,
// which takes the rows of a pane tiled below it, fails here.

import { resizeBarPane } from "../../src/bar-pane/resize";
import { PANE_LAYOUT, tiledBelow } from "../../src/tmux-layout";
import { TmuxColumn } from "../helpers/tmux-column";
import { tmuxCall } from "../helpers/tmux-guard";

const own = { socket: "/fixture/tmux", server: 9, pane: "%4", truecolor: null };
const claude = "%1";

function fakeTmux(column: TmuxColumn) {
  return {
    launch: async (spec: { args?: readonly string[] }) => {
      const { commands } = tmuxCall(spec.args ?? []);
      const lines = commands.map((command) => {
        const [name, ...words] = command;
        if (name === "display-message") {
          expect(words.slice(0, 2)).toEqual(["-p", "-t"]);
          expect(words[3]).toBe(PANE_LAYOUT);
          return column.layoutRow(words[2]!);
        }
        expect([name, ...words.slice(0, 4)]).toEqual([
          "if-shell",
          "-F",
          "-t",
          own.pane,
          "#{==:#{window_zoomed_flag},0}",
        ]);
        const [, target, rows] = /^resize-pane -t (%\d+) -y (\d+)$/.exec(
          words[4]!,
        )!;
        // The condition asserted above, against the window's zoom.
        if (!column.zoomed) column.resize(target!, Number(rows));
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

test.each([
  ["with a pane tiled below it", [[claude, 30], ["%7", 10]] as const],
  ["last in its column", [[claude, 30]] as const],
])("the bar pane right below Claude's pane %s grows and shrinks across their border alone", async (_, panes) => {
  const column = new TmuxColumn(panes);
  column.split(claude, own.pane, 1);
  const below = () =>
    panes.length > 1 ? column.height("%7") : "none below";
  const before = below();
  for (const rows of [9, 3, 14, 1]) {
    expect(
      await resizeBarPane(fakeTmux(column), own, claude, rows),
    ).toMatchObject({ kind: "ok" });
    expect([column.height(own.pane), column.height(claude) + rows]).toEqual([
      rows,
      29,
    ]);
    expect(below()).toBe(before);
  }
});

test("a bar pane that is not right below Claude's pane holds no strip and resizes itself", async () => {
  const column = new TmuxColumn([
    [claude, 20],
    ["%7", 10],
  ]);
  column.split("%7", own.pane, 2);
  await resizeBarPane(fakeTmux(column), own, claude, 5);
  expect([column.height(claude), column.height(own.pane)]).toEqual([20, 5]);
});

test("a zoomed window holds no strip and keeps its panes as they are", async () => {
  const column = new TmuxColumn([[claude, 30]]);
  column.split(claude, own.pane, 2);
  column.zoomed = true;
  const panes = column.geometry();
  expect(tiledBelow(panes.get(claude)!, panes.get(own.pane)!)).toBe(false);
  await resizeBarPane(fakeTmux(column), own, claude, 6);
  expect(column.height(own.pane)).toBe(2);
});
