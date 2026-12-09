import { once } from "node:events";
import { createInterface } from "node:readline";
import { paneSessionRecord } from "../helpers/pane-session-record";
import { privatePty } from "../helpers/private-pty";
import { processLauncher } from "../helpers/host";
import path from "node:path";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import {
  systemWatchDirectory,
  WatcherRegistry,
} from "../../src/daemon/cache/watchers";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import {
  createTmuxSourceEdges,
  TmuxSourceAuthority,
} from "../../src/daemon/tmux-source-authority";
import { eventually, testDir } from "../helpers/test-end";

test("a render finds only the interactive record on its own private pane, including an atomic /clear before the next render", async () => {
  const root = testDir("candy-owner-");
  const registry = new WatcherRegistry({
    clock: systemTimekeeper,
    watchDirectory: systemWatchDirectory,
  });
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
  const authority = new TmuxSourceAuthority({
    ...createTmuxSourceEdges(processLauncher, registry),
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
    const put = paneSessionRecord(root, pid);
    put(first, "reused-pid");
    await authority.report(a!.source, first, pid, root);
    expect(authority.session(a!.source)).toBeNull();
    put(first);
    // The corrected record is watched: its change re-reads the pane.
    await eventually(
      async () => authority.session(a!.source) === first,
      "the corrected record to confirm its pane",
    );
    await authority.report(b!.source, first, pid, root);
    expect(authority.session(b!.source)).toBeNull();
    expect(authority.session(a!.source)).toBe(first);
    await authority.report(a!.source, next, pid, root);
    await authority.report(
      a!.source,
      sessionIdOf("unrelated"),
      process.pid,
      root,
    );
    expect(authority.session(a!.source)).toBe(first);
    put(next);
    await handoff.promise;
    expect(authority.session(a!.source)).toBe(next);
  } finally {
    authority.close();
    registry.closeAll();
  }
});
