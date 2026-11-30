import {
  detectTmuxHint,
  paneIn,
  paneKey,
  readTmux,
  sighting,
  tmuxEnvOf,
} from "../../src/tmux-hint";

// tmux takes the socket as the part before the first comma, and the server is
// the pid after it. The host reads the reported `$TMUX` here for the sessions
// of either client runtime.
describe("readTmux", () => {
  const PANE = "%3";

  test.each([
    {},
    { TMUX: "/tmp/tmux-1/default,10,0" },
    { TMUX_PANE: PANE },
    { TMUX: "", TMUX_PANE: PANE },
    { TMUX: "/tmp/tmux-1/default,10,0", TMUX_PANE: "" },
  ])("outside tmux unless both TMUX and TMUX_PANE are set: %p", (env) => {
    expect(readTmux(env)).toBeNull();
  });

  test("names the socket, the server and the pane", () => {
    expect(
      readTmux({
        TMUX: "/tmp/tmux-1/default,4242,7",
        TMUX_PANE: PANE,
        CLAUDE_CODE_TMUX_TRUECOLOR: "1",
      }),
    ).toEqual({
      socket: "/tmp/tmux-1/default",
      server: 4242,
      pane: PANE,
      truecolor: "1",
    });
  });

  test.each([
    "/tmp/tmux-1/default",
    "/tmp/tmux-1/default,",
    "/tmp/tmux-1/default,,0",
    "/tmp/tmux-1/default,abc,0",
    "/tmp/tmux-1/default,0,0",
    "/tmp/tmux-1/default,-5,0",
    "/tmp/tmux-1/default,1.5,0",
    "/tmp/tmux-1/default,0x10,0",
    "/tmp/tmux-1/default,99999999999999999999,0",
    ",123,0",
  ])("a $TMUX of %p is malformed, and the state holds its value", (tmux) => {
    expect(readTmux({ TMUX: tmux, TMUX_PANE: PANE })).toEqual({
      malformed: tmux,
    });
  });

  test("tmuxEnvOf is what readTmux reads a hint back from", () => {
    const hint = { socket: "/s/x", server: 77, pane: "%9", truecolor: "1" };
    expect(readTmux(tmuxEnvOf(hint))).toEqual(hint);
    expect(readTmux(tmuxEnvOf({ ...hint, truecolor: null }))).toEqual({
      ...hint,
      truecolor: null,
    });
  });
});

// What both runtimes send a host older than the environment snapshot: no
// server, whatever `$TMUX` holds.
describe("detectTmuxHint", () => {
  test("is the facts alone, and a malformed $TMUX still gives its socket", () => {
    expect(
      detectTmuxHint({
        TMUX: "/tmp/tmux-1/default,abc,0",
        TMUX_PANE: "%3",
        CLAUDE_CODE_TMUX_TRUECOLOR: "",
      }),
    ).toEqual({ socket: "/tmp/tmux-1/default", pane: "%3", truecolor: null });
  });
});

describe("a pane's identity", () => {
  const view = (serverPid: number) => ({
    serverPid,
    panes: new Map([["%0", "the pane"]]),
  });
  const hint = { socket: "/s", server: 10, pane: "%0" } as const;

  test("differs between two servers at one socket", () => {
    expect(paneKey(hint)).not.toBe(paneKey({ ...hint, server: 11 }));
  });

  test("is in a server's view only on the server it names", () => {
    expect(paneIn(view(10), hint)).toBe("the pane");
    expect(paneIn(view(11), hint)).toBeUndefined();
    expect(paneIn(view(10), { ...hint, pane: "%1" })).toBeUndefined();
  });

  test("a view is unobserved, the hint's server's, or another's", () => {
    expect(sighting(undefined, hint)).toEqual({ kind: "unobserved" });
    expect(sighting(view(10), hint).kind).toBe("current");
    expect(sighting(view(11), hint)).toEqual({ kind: "replaced" });
  });
});
