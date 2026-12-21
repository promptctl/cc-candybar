import { barPaneArgv, parseBarPaneArgv } from "../../src/bar-pane/args";

// [LAW:locality-or-seam] Each child's argv is spelled by the host and read by
// the child through one module, so what the host spells is what the child
// reads back.
const source = { socket: "/tmp/tmux-1/default", pane: "%3", server: 4242 };
const INSTANCE = "ef584b38-1144-4257-9bc2-7f1b01c773ec";

describe("the bar pane's argv", () => {
  test("reads back what the host spelled", () => {
    expect(parseBarPaneArgv(barPaneArgv(source, INSTANCE))).toEqual({
      pane: "%3",
      server: 4242,
      instance: INSTANCE,
    });
  });
});
