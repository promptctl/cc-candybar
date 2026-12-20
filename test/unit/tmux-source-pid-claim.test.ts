import { createTmuxSourceEdges } from "../../src/daemon/tmux-source-edge";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { Launcher } from "../../src/proc/launcher";

// A ps listing for one pane tty: the pane's root shell (pid 100, foreground
// group 100) and the agent process (pid 200) in the same group.
const LISTING = [
  "100 1 100 100 ttys001 Mon Dec  9 14:00:00 2026",
  "200 100 100 100 ttys001 Mon Dec  9 14:00:01 2026",
].join("\n");

const launcher = {
  launch: async () => ({
    ok: true as const,
    stdout: LISTING,
    stderr: "",
    exitCode: 0,
    signal: null,
  }),
} as unknown as Pick<Launcher, "launch">;

describe("a reported pid claim", () => {
  it("confirms the session whose process stands in the pane foreground", async () => {
    const edges = createTmuxSourceEdges(launcher);
    const proof = await edges.inspect({ pid: 100, tty: "/dev/ttys001" }, [
      { sid: sessionIdOf("muse-session"), pid: 200 },
    ]);
    expect(proof).toEqual({
      kind: "confirmed",
      sid: sessionIdOf("muse-session"),
    });
  });

  it("does not confirm a pid outside the pane foreground", async () => {
    const edges = createTmuxSourceEdges(launcher);
    const proof = await edges.inspect({ pid: 100, tty: "/dev/ttys001" }, [
      { sid: sessionIdOf("muse-session"), pid: 999 },
    ]);
    expect(proof.kind).not.toBe("confirmed");
  });

  // A caller tells the person why a pane was not confirmed, so a pane the
  // listing cannot place answers with its cause rather than rejecting.
  it("answers a pane whose root is not on the listed tty as unknown, with the cause", async () => {
    const edges = createTmuxSourceEdges(launcher);
    const proof = await edges.inspect({ pid: 100, tty: "/dev/ttys009" }, [
      { sid: sessionIdOf("muse-session"), pid: 200 },
    ]);
    expect(proof).toEqual({
      kind: "unknown",
      reason: "source pane root has no matching foreground tty",
    });
  });
});
