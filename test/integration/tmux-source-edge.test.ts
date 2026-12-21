import { once } from "node:events";
import { createInterface } from "node:readline";
import { kernelFor } from "../../src/proc/kernel";
import { privatePty } from "../helpers/private-pty";
import { processLauncher } from "../helpers/host";
import path from "node:path";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import {
  createTmuxSourceEdges,
  TmuxSourceAuthority,
} from "../../src/daemon/tmux-source-authority";
import { eventually, testDir } from "../helpers/test-end";

test("a reported process confirms only its own private pane, and a new session on the same process takes it on its next report", async () => {
  const root = testDir("candy-owner-");
  const first = sessionIdOf("old"),
    next = sessionIdOf("new");
  const handoff = Promise.withResolvers<void>();
  const confirmed = jest.fn((_source, _sid) => {
    if (_sid === next) handoff.resolve();
  });
  // Linux verifies the caller's real parent, process group and terminal
  // foreground group in /proc. Each source names its own foreground child.
  const targets = await Promise.all(
    ["one", "two"].map(async (name, i) => {
      const { child, closed } = privatePty([
        "/bin/sh",
        "-c",
        'printf "%s %s\\n" "$$" "$(tty)"; exec cat',
      ]);
      const lines = createInterface({ input: child.stdout });
      const line = await Promise.race([
        once(lines, "line").then(([s]) => String(s)),
        closed.then(([code, signal]) => {
          throw Error(
            `pane exited before reporting its tty: ${code} ${signal}`,
          );
        }),
      ]);
      lines.close();
      const fact = /^(\d+) (\/dev\/\S+)$/.exec(line);
      if (!fact) throw Error("invalid child tty: " + line);
      return {
        pid: Number(fact[1]),
        tty: fact[2]!,
        source: {
          socket: path.join(root, name),
          server: 100 + i,
          pane: "%0",
          truecolor: null,
        },
      };
    }),
  );
  const kernel = kernelFor(path.resolve("dist/index.mjs"));
  const launch = jest.fn(processLauncher.launch);
  const authority = new TmuxSourceAuthority({
    ...createTmuxSourceEdges({ clock: processLauncher.clock, launch }, kernel),
    confirmed,
    log: () => {},
  });
  try {
    for (const { source, pid, tty } of targets) {
      authority.observed(source.socket, {
        serverPid: source.server,
        panes: new Map([[source.pane, { process: { pid, tty } }]]),
      });
    }
    const [a, b] = targets;
    const pid = a!.pid;
    if (process.platform === "linux") {
      const live = a!.tty;
      const table = await kernel!.terminals!(
        new Set(["/dev/pts/999999999", live]),
      );
      expect(table.get(live)?.get(pid)?.pid).toBe(pid);
    }
    // The one bar: the named process stands in this pane's foreground.
    await authority.report(a!.source, { sid: first, pid });
    expect(authority.session(a!.source)).toBe(first);
    // The same process names nothing in another pane.
    await authority.report(b!.source, { sid: first, pid });
    expect(authority.session(b!.source)).toBeNull();
    expect(authority.session(a!.source)).toBe(first);
    // A process that stands in no pane confirms nothing.
    await authority.report(a!.source, {
      sid: sessionIdOf("unrelated"),
      pid: process.pid,
    });
    expect(authority.session(a!.source)).toBe(first);
    // A new session on the same process takes the pane on its next report,
    // as after a /clear: no record is read and nothing is watched.
    await authority.report(a!.source, { sid: next, pid });
    await handoff.promise;
    if (kernel) expect(launch).not.toHaveBeenCalled();
    expect(authority.session(a!.source)).toBe(next);
  } finally {
    authority.close();
  }
});
