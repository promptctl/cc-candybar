import { barPaneArgv, parseBarPaneArgv } from "../../src/bar-pane/args";
import { barWindowArgv, parseBarWindowArgv } from "../../src/bar-window/args";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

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

describe("the window follower's argv", () => {
  const spelled = barWindowArgv("s1", source);

  test("reads back what the host spelled", () => {
    expect(parseBarWindowArgv(spelled)).toEqual({
      session: sessionIdOf("s1"),
      target: source,
    });
  });

  test.each([
    ["a missing field", spelled.slice(0, 3)],
    ["an extra field", [...spelled, "x"]],
    ["a server that is not a pid", ["s1", source.socket, "0", "%3"]],
    [
      "a pane that is not a pane id",
      ["s1", source.socket, "4242", "3"],
    ],
    [
      "a retired placement argument",
      ["s1", source.socket, "4242", "%3", "float"],
    ],
    ["an empty socket", ["s1", "", "4242", "%3"]],
  ])("refuses %s", (_what, argv) => {
    expect(() => parseBarWindowArgv(argv)).toThrow();
  });
});
