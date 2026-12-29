import { compareStructural, reaction } from "mobx";
import { DeclaredSurfaces } from "../../src/daemon/declared-bar-panes";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import type { WindowDemand } from "../../src/daemon/window-demand";
import { heldClock } from "../helpers/held-clock";

const paneOn = (socket: string) => ({
  kind: "pane" as const,
  hint: { pane: "%1", socket, server: 10, truecolor: null },
});

// A session's surface needs its tmux server observed while it is on the pane
// or window lane, or its window still presents through a handoff; the server
// is the one its reported pane is on.
test("the servers a session's surface needs follow its lane, its handoff and its reported pane", () => {
  const onPane = sessionIdOf("on-pane"),
    onWindow = sessionIdOf("on-window"),
    handingOff = sessionIdOf("handing-off"),
    onStatusline = sessionIdOf("on-statusline"),
    noPane = sessionIdOf("no-pane");
  let presenting: SessionId[] = [handingOff];
  let movedTo: string | null = null;
  const paneOf = (sid: SessionId) =>
    sid === noPane
      ? ({ kind: "refused", reason: "not in tmux" } as const)
      : paneOn(sid === onPane && movedTo ? movedTo : `/tmp/${sid}`);
  const surfaces = new DeclaredSurfaces({
    panesOf: (sid) => {
      const pane = paneOf(sid);
      return pane.kind === "pane" ? [pane.hint] : [];
    },
    sitesOf: (sid) => {
      const pane = paneOf(sid);
      return [
        {
          pid: 1,
          target:
            pane.kind === "pane" ? { kind: "pane", pane: pane.hint } : pane,
        },
      ];
    },
    terminalOwner: () => undefined,
    host: { node: ["/test/node"], entry: "/test/bundle", socket: "/test/d" },
    edge: {
      find: async () => null,
      open: async () => {
        throw Error("no pane opens");
      },
      retire: async () => {},
    },
    clock: heldClock(new Date(100)),
    log: () => {},
    presenting: () => presenting,
    windows: () => {},
    subscribe: () => () => {},
    announce: () => {},
    interest: () => () => {},
    inPane: (_source, act) => act(),
    geometry: () => null,
  });
  surfaces.declare({
    [onPane]: { lane: "pane" },
    [onWindow]: { lane: "window" },
    [handingOff]: { lane: "statusline" },
    [onStatusline]: { lane: "statusline" },
    [noPane]: { lane: "pane" },
  });
  expect(new Map(surfaces.servers())).toEqual(
    new Map([
      [onPane, [`/tmp/${onPane}`]],
      [onWindow, [`/tmp/${onWindow}`]],
      [handingOff, [`/tmp/${handingOff}`]],
    ]),
  );

  presenting = [];
  surfaces.reported();
  expect(new Map(surfaces.servers())).toEqual(
    new Map([
      [onPane, [`/tmp/${onPane}`]],
      [onWindow, [`/tmp/${onWindow}`]],
    ]),
  );

  // Observed, so the host's observation follows a session's server whatever
  // changed it, and a report that changes nothing wakes nothing.
  const seen: string[][] = [];
  const stop = reaction(
    () => [...surfaces.servers().values()].flat().sort(),
    (servers) => seen.push(servers),
    { equals: compareStructural },
  );
  surfaces.reported();
  movedTo = "/tmp/elsewhere";
  surfaces.reported();
  expect(seen).toEqual([["/tmp/elsewhere", `/tmp/${onWindow}`]]);
  stop();
});

// Claude's own terminal shows one conversation's rows: the one whose answer
// it last took. Another conversation there follows nothing.
test("a terminal's window demand is its last take's session alone, and no server is observed for it", () => {
  const shown = sessionIdOf("shown"),
    suspended = sessionIdOf("suspended"),
    elsewhere = sessionIdOf("elsewhere");
  const tab = (pid: number, tty = "/dev/ttys1") =>
    ({ kind: "terminal", pid, tty }) as const;
  const sites = new Map([
    [shown, tab(1)],
    [suspended, tab(2)],
    [elsewhere, tab(3, "/dev/ttys2")],
  ]);
  const demands: Array<ReadonlyMap<SessionId, WindowDemand>> = [];
  const surfaces = new DeclaredSurfaces({
    panesOf: () => [],
    sitesOf: (sid) => [{ pid: sites.get(sid)!.pid, target: sites.get(sid)! }],
    terminalOwner: (site) => (site.tty === "/dev/ttys1" ? shown : undefined),
    host: { node: ["/test/node"], entry: "/test/bundle", socket: "/test/d" },
    edge: {
      find: async () => null,
      open: async () => {
        throw Error("no pane opens");
      },
      retire: async () => {},
    },
    clock: heldClock(new Date(100)),
    log: () => {},
    windows: (desired) => demands.push(desired),
    subscribe: () => () => {},
    announce: () => {},
    interest: () => () => {},
    inPane: (_source, act) => act(),
    geometry: () => null,
  });
  surfaces.declare({
    [shown]: { lane: "window" },
    [suspended]: { lane: "window" },
    [elsewhere]: { lane: "window" },
  });
  expect(demands.at(-1)).toEqual(
    new Map([
      [shown, [{ pid: 1, target: tab(1) }]],
      [elsewhere, [{ pid: 3, target: tab(3, "/dev/ttys2") }]],
    ]),
  );
  expect(new Map(surfaces.servers())).toEqual(new Map());
});
