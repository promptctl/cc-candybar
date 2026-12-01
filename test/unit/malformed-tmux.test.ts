import { randomUUID } from "node:crypto";
import { runBarPane } from "../../src/bar-pane/index";
import { malformedTmuxError, tmuxPaneOf } from "../../src/tmux-hint";
import { HOST } from "../../scripts/lib/host";
import { worldOf } from "../helpers/host";

// A `$TMUX` that is not socket,server-pid,session-id is the session's own
// environment: each consumer says so, and none blames the client's age.
const MALFORMED = "/tmp/tmux-1/default";

describe("tmuxPaneOf", () => {
  test("a malformed $TMUX is refused with its own message, not the client-too-old one", () => {
    expect(tmuxPaneOf({ malformed: MALFORMED })).toEqual({
      kind: "refused",
      reason: malformedTmuxError(MALFORMED),
    });
  });

  test("a client that reported nothing is the one that may predate the daemon", () => {
    expect(tmuxPaneOf(undefined)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("may predate this daemon"),
    });
  });

  test("a client outside tmux has no pane to act in, and says so without blaming the client", () => {
    expect(tmuxPaneOf(null)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("not running inside tmux"),
    });
  });
});

describe("a bar pane in a malformed $TMUX", () => {
  test("refuses to start, naming the value", async () => {
    const written: string[] = [];
    const stderr = jest
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
    try {
      const world = worldOf({
        ...HOST,
        env: { TMUX: MALFORMED, TMUX_PANE: "%3" },
      });
      expect(await runBarPane(["%1", "42", randomUUID()], world)).toBe(1);
    } finally {
      stderr.mockRestore();
    }
    expect(written.join("")).toContain(malformedTmuxError(MALFORMED));
  });

  test("a pane on another server than the host named refuses to start, naming both", async () => {
    const written: string[] = [];
    const stderr = jest
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
    try {
      const world = worldOf({
        ...HOST,
        env: { TMUX: "/tmp/tmux.sock,43,0", TMUX_PANE: "%3" },
      });
      expect(await runBarPane(["%1", "42", randomUUID()], world)).toBe(1);
    } finally {
      stderr.mockRestore();
    }
    expect(written.join("")).toContain("runs on tmux server 43, not the 42");
  });
});
