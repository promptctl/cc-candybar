import {
  paneSessionRecord,
  processRecordIdentity,
} from "../helpers/pane-session-record";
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
  // A snapshot already identifies the foreground process on each pane.
  // Supply its tty listing at the ps boundary. Kernel identity and the
  // watched Claude record are real; neither needs a terminal session.
  const targets = [process.pid, process.ppid].map((pid, i) => ({
    pid,
    start: processRecordIdentity(pid).start,
    tty: `ttys00${i}`,
    source: {
      socket: path.join(root, String(i)),
      server: 100 + i,
      pane: "%0",
      truecolor: null,
    },
  }));
  const authority = new TmuxSourceAuthority({
    ...createTmuxSourceEdges(
      {
        launch: async ({ bin, args }) => {
          expect(bin).toBe("ps");
          const target = targets.find(({ tty }) => tty === args?.[1]);
          if (!target) throw Error("unexpected tty: " + args?.[1]);
          expect(args).toEqual([
            "-t",
            target.tty,
            "-o",
            "pid=,ppid=,pgid=,tpgid=,tty=,lstart=",
          ]);
          const { pid, start, tty } = target;
          return {
            ok: true,
            exitCode: 0,
            stderr: "",
            stdout: `${pid} 1 ${pid} ${pid} ${tty} ${start}\n`,
          };
        },
      },
      registry,
    ),
    confirmed,
    log: () => {},
  });
  try {
    for (const { source, pid, tty } of targets) {
      authority.observed(source.socket, {
        serverPid: source.server,
        panes: new Map([
          [source.pane, { process: { pid, tty: "/dev/" + tty } }],
        ]),
      });
    }
    const [a, b] = targets;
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
    await authority.report(a!.source, sessionIdOf("unrelated"), b!.pid, root);
    expect(authority.session(a!.source)).toBe(first);
    put(next);
    await handoff.promise;
    expect(authority.session(a!.source)).toBe(next);
  } finally {
    authority.close();
    registry.closeAll();
  }
});
