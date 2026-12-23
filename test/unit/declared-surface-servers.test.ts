import { compareStructural, reaction } from "mobx";
import { DeclaredSurfaces } from "../../src/daemon/declared-bar-panes";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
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
  const surfaces = new DeclaredSurfaces({
    paneOf: (sid) =>
      sid === noPane
        ? { kind: "refused", reason: "not in tmux" }
        : paneOn(sid === onPane && movedTo ? movedTo : `/tmp/${sid}`),
    host: { node: ["/test/node"], bundle: "/test/bundle", socket: "/test/d" },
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
      [onPane, `/tmp/${onPane}`],
      [onWindow, `/tmp/${onWindow}`],
      [handingOff, `/tmp/${handingOff}`],
    ]),
  );

  presenting = [];
  surfaces.reported();
  expect(new Map(surfaces.servers())).toEqual(
    new Map([
      [onPane, `/tmp/${onPane}`],
      [onWindow, `/tmp/${onWindow}`],
    ]),
  );

  // Observed, so the host's observation follows a session's server whatever
  // changed it, and a report that changes nothing wakes nothing.
  const seen: string[][] = [];
  const stop = reaction(
    () => [...surfaces.servers().values()].sort(),
    (servers) => seen.push(servers),
    { equals: compareStructural },
  );
  surfaces.reported();
  movedTo = "/tmp/elsewhere";
  surfaces.reported();
  expect(seen).toEqual([["/tmp/elsewhere", `/tmp/${onWindow}`]]);
  stop();
});
