import { paneSessionRecord } from "../helpers/pane-session-record";
import { mkdirSync } from "node:fs";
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
import { processLauncher } from "../helpers/host";
import { tmuxServer } from "../helpers/private-tmux";
import { testDir } from "../helpers/test-end";

test("a legacy render finds only the interactive record on its own private pane, including an atomic /clear before the next render", async () => {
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
  const authority = new TmuxSourceAuthority({
    ...createTmuxSourceEdges(processLauncher, registry),
    confirmed,
    log: () => {},
  });
  try {
    const targets = ["one", "two"].map((name) => {
      const dir = path.join(root, name);
      mkdirSync(dir);
      const server = tmuxServer(dir, { cols: 90, rows: 25 });
      const [serverPid, pid, tty] = server
        .run(
          "display-message",
          "-t",
          server.pane,
          "-p",
          "#{pid} #{pane_pid} #{pane_tty}",
        )
        .trim()
        .split(" ");
      const source = {
        socket: server.socket,
        pane: server.pane,
        server: Number(serverPid),
        truecolor: null,
      };
      authority.observed(server.socket, {
        serverPid: Number(serverPid),
        panes: new Map([
          [server.pane, { process: { pid: Number(pid), tty: tty! } }],
        ]),
      });
      return { source, pid: Number(pid) };
    });
    const [a, b] = targets;
    expect(a!.source.pane).toBe(b!.source.pane);
    const pid = a!.pid;
    const put = paneSessionRecord(root, pid);
    put(first, "reused-pid");
    await authority.report(a!.source, first, undefined, root);
    expect(authority.session(a!.source)).toBeNull();
    put(first);
    await authority.report(a!.source, first, pid, root);
    await authority.report(b!.source, first, undefined, root);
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
    // The authority watches the servers, so it closes before their test's
    // end ends them.
    authority.close();
    registry.closeAll();
  }
});
