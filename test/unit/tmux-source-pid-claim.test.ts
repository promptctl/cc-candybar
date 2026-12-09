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

const watchers = { acquire: () => () => {} };

describe("a feeder-reported pid claim", () => {
  it("confirms the session whose process stands in the pane foreground", async () => {
    const edges = createTmuxSourceEdges(launcher, watchers as never);
    const proof = await edges.inspect(
      { pid: 100, tty: "/dev/ttys001" },
      [{ sid: sessionIdOf("muse-session"), configDir: "", pid: 200 }],
      () => {},
    );
    expect(proof).toEqual({
      kind: "confirmed",
      sid: sessionIdOf("muse-session"),
      outside: [],
    });
  });

  it("does not confirm a pid outside the pane foreground", async () => {
    const edges = createTmuxSourceEdges(launcher, watchers as never);
    const proof = await edges.inspect(
      { pid: 100, tty: "/dev/ttys001" },
      [{ sid: sessionIdOf("muse-session"), configDir: "", pid: 999 }],
      () => {},
    );
    expect(proof.kind).not.toBe("confirmed");
  });
});
