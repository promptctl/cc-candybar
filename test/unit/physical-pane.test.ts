import { CLAUDE_STATUSLINE_FOOTER } from "../../src/agents/claude-code";
import type {
  PaneFacts,
  ServerGeometry,
} from "../../src/daemon/pane-visibility";
import { DeclaredSurfaces } from "../../src/daemon/declared-bar-panes";
import { stripBound } from "../../src/daemon/strips";
import { TmuxWindow, pane, rows, type Cell } from "../helpers/tmux-window";
import type { BarPaneEdge, ManagedPane } from "../../src/daemon/lane-setup";
import type { PaneHello, PaneStream } from "../../src/daemon/pane-subscription";
import { FrameFeeds } from "../../src/daemon/frame-feed";
import {
  followingOf,
  type Viewers,
} from "../../src/renderer-interface/interface";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { heldClock } from "../helpers/held-clock";
import type { WindowDemand } from "../../src/daemon/window-demand";
import { WINDOW_SERVER_REPLACED } from "../../src/daemon/window-followers";
import type { SessionId } from "../../src/daemon/foundations/session-id";

const source = {
  pane: "%1",
  socket: "/fixture/tmux",
  server: 10,
  truecolor: null,
};
const a = sessionIdOf("first"),
  b = sessionIdOf("second");
const enabled = { lane: "pane" } as const;
const off = { lane: null } as const;
const host = {
  node: ["/test/node"],
  entry: "/test/bundle",
  socket: "/test/daemon",
};
const turn = () => new Promise<void>((r) => process.nextTick(r));

function rig(
  existing?: ManagedPane,
  windows: (desired: ReadonlyMap<SessionId, WindowDemand>) => void = () => {},
) {
  const clock = heldClock(new Date(100));
  let physical = existing ?? null;
  const journal: string[] = [];
  const viewers: Viewers[] = [];
  const edge: BarPaneEdge = {
    find: jest.fn(async () => physical),
    open: jest.fn(
      async (_src, _host, instance) => (physical = { drawing: "%2", instance }),
    ),
    retire: jest.fn(async () => {
      journal.push("retire");
      physical = null;
    }),
  };
  const feeds = new FrameFeeds({
    shown: () => true,
    watchingChanged: () => {},
    log: () => {},
    requestChanged: () => {},
    publishFrame: () => {
      throw Error("no frame expected");
    },
    acknowledgeDisplayed: () => {},
    deliver: async (make) => {
      viewers.push(make());
      return { kind: "answered" };
    },
  });
  let placed: ServerGeometry | null = null;
  const surfaces = new DeclaredSurfaces({
    clock,
    host,
    edge,
    log: (_level, msg) => journal.push(msg),
    panesOf: () => [source],
    sitesOf: () => [{ pid: 1, target: { kind: "pane", pane: source } }],
    terminalOwner: () => undefined,
    windows,
    interest: () => () => {},
    inPane: (_src, act) => act(),
    subscribe: (sid, sub, replaces) => feeds.subscribe(sid, sub, replaces),
    announce: () => feeds.announce(),
    geometry: () => placed,
  });
  const observe = (
    withDrawing = true,
    shown = true,
    zoomed = false,
    mouse = true,
  ) => {
    const fact = {
      shown,
      zoomed,
      mouse,
      process: { pid: 33, tty: "/dev/fixture" },
    };
    const panes = new Map([[source.pane, fact]]);
    // Claude's pane, and the drawing pane split off it: 20 and 3 rows.
    const window = new TmuxWindow(pane(source.pane, 24));
    if (withDrawing) {
      panes.set("%2", fact);
      window.split(source.pane, "%2", 3);
    }
    placed = { serverPid: 10, panes: window.panes() };
    surfaces.observed(source.socket, { serverPid: 10, panes });
  };
  const hello = (): PaneHello => {
    if (!physical) throw Error("no physical split");
    return {
      source: source.pane,
      socket: source.socket,
      serverPid: 10,
      followerPid: 33,
      ...physical,
    };
  };
  const stream: PaneStream = {
    disconnect: jest.fn(),
    update: jest.fn(),
    refused: (reason) => journal.push("refused " + reason),
  };
  const demand = () => {
    observe(false);
    surfaces.confirmed(source, a);
    surfaces.declare({ [a]: enabled, [b]: enabled });
  };
  return {
    clock,
    edge,
    feeds,
    surfaces,
    bound: (sid: SessionId) =>
      stripBound(surfaces.strips(sid), () => placed, CLAUDE_STATUSLINE_FOOTER),
    observe,
    // The server tiles its panes anew, and no pane's facts change.
    tile: (layout: Cell) => {
      placed = { serverPid: 10, panes: new TmuxWindow(layout).panes() };
      surfaces.moved(source.socket);
    },
    hello,
    stream,
    demand,
    journal,
    viewers,
    disappear: () => {
      physical = null;
      observe(false);
    },
    setPhysical: (p: ManagedPane) => {
      physical = p;
    },
  };
}

test("hidden and unknown placement retain the acknowledged handoff, move once on clear, and idle at the hidden rate", async () => {
  const r = rig();
  r.demand();
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(1);
  expect(r.feeds.getStats().subscribers).toBe(0);
  r.observe();
  r.surfaces.enroll(r.hello(), r.stream);
  expect(followingOf(r.feeds.viewers()[a])).toEqual(new Set(["pane"]));
  r.observe(true, false);
  expect(r.feeds.viewers()[a]).toMatchObject({
    shown: false,
    lanes: { pane: { subscribers: 1, drawing: true } },
    pointer: null,
  });
  r.surfaces.observed(source.socket, null);
  expect(r.feeds.getStats().subscribers).toBe(1);
  r.observe(true, true, true, false);
  expect(r.stream.update).toHaveBeenLastCalledWith(
    expect.objectContaining({
      session: a,
      shown: true,
      zoomed: true,
      mouse: false,
    }),
    null,
  );
  const oldOwner = jest.mocked(r.stream.update).mock.lastCall![0].owner;
  const pointer = { id: oldOwner, pointer: { gestures: [], hover: "test" } };
  expect(r.feeds.pointerOf(a, pointer).kind).toBe("ok");
  const from = r.viewers.length;
  r.surfaces.confirmed(source, b);
  expect(r.viewers.slice(from).map((v) => Object.keys(v))).toEqual([[b]]);
  expect(r.feeds.pointerOf(a, pointer).kind).toBe("refused");
  expect(r.stream.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ session: b }),
    null,
  );
  expect(r.edge.open).toHaveBeenCalledTimes(1);
  r.surfaces.confirmed(source, a);
  expect(r.feeds.pointerOf(a, pointer).kind).toBe("refused");
  r.surfaces.confirmed(source, b);
  r.surfaces.declare({ [a]: enabled, [b]: off });
  expect(r.journal).toContain("refused tmux pane surface switched off");
  expect(r.edge.retire).not.toHaveBeenCalled();
  expect(r.feeds.viewers()).toEqual({});
  r.disappear();
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(1);
});

test("a lost observation of the server leaves a shown pane's placement and pointer claim as they were", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  r.surfaces.enroll(r.hello(), r.stream);
  r.observe(true, true, false, true);
  const placed = jest.mocked(r.stream.update).mock.lastCall![0];
  const pointer = { id: placed.owner, pointer: { gestures: [], hover: null } };
  expect(r.feeds.pointerOf(a, pointer).kind).toBe("ok");
  const updates = jest.mocked(r.stream.update).mock.calls.length;
  r.surfaces.observed(source.socket, null);
  expect(jest.mocked(r.stream.update).mock.calls.length).toBe(updates);
  expect(r.feeds.pointerOf(a, pointer).kind).toBe("ok");
});

test("a pane that switches session while its observation is lost does not carry the facts seen for the other", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  r.surfaces.enroll(r.hello(), r.stream);
  r.observe(true, true, false, true);
  expect(jest.mocked(r.stream.update).mock.lastCall![0]).toMatchObject({
    session: a,
    shown: true,
    mouse: true,
  });
  r.surfaces.observed(source.socket, null);
  r.surfaces.confirmed(source, b);
  expect(jest.mocked(r.stream.update).mock.lastCall![0]).toMatchObject({
    session: b,
    shown: false,
    mouse: false,
  });
});

test("the drawing pane is its session's strip while assigned the session, and bounds that session's bar alone", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  expect(r.bound(a)).toBeUndefined();
  r.surfaces.enroll(r.hello(), r.stream);
  // Claude's pane and the strip trade 23 rows, which leave a 4-row strip.
  expect([r.bound(a), r.bound(b)]).toEqual([4, undefined]);
  r.surfaces.confirmed(source, b);
  expect([r.bound(a), r.bound(b)]).toEqual([undefined, 4]);
  r.surfaces.declare({ [a]: enabled, [b]: off });
  expect(r.bound(b)).toBeUndefined();
});

test("a layout that stops holding the bar pane's height places it again, with its pointer kept", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  // A pane between Claude's and the strip, whose rows a resize would take.
  r.tile(rows(pane(source.pane, 20), pane("%7", 5), pane("%2", 3)));
  r.surfaces.enroll(r.hello(), r.stream);
  const held = jest.mocked(r.stream.update).mock.lastCall![0];
  expect(held).toMatchObject({ session: a, shown: true, held: true });
  // It closes, and Claude's pane takes its rows: the strip's height stays put,
  // and now a resize trades rows with Claude's pane.
  r.tile(rows(pane(source.pane, 26), pane("%2", 3)));
  expect(r.stream.update).toHaveBeenLastCalledWith(
    { ...held, held: false },
    null,
  );
});

test("the physical split is recoverable before the host gets its reply; a hanging-up hello cannot create another", async () => {
  const r = rig();
  let reply!: (v: ManagedPane) => void;
  jest.mocked(r.edge.open).mockImplementationOnce(async (_s, _h, instance) => {
    const committed = { drawing: "%2", instance };
    r.setPhysical(committed);
    return new Promise<ManagedPane>((resolve) => {
      reply = resolve;
    });
  });
  r.demand();
  await turn();
  const hello = r.hello();
  r.observe();
  const beforeReply = r.surfaces.enroll(hello, r.stream);
  beforeReply();
  expect(r.feeds.getStats().subscribers).toBe(0);
  r.surfaces.close();
  const next = rig({ drawing: hello.drawing, instance: hello.instance });
  next.observe();
  next.surfaces.enroll(hello, next.stream);
  await turn();
  expect(next.feeds.getStats().subscribers).toBe(0);
  next.surfaces.declare({ [a]: enabled });
  next.surfaces.confirmed(source, a);
  await turn();
  expect(next.feeds.getStats().subscribers).toBe(1);
  expect(next.edge.open).not.toHaveBeenCalled();
  reply({ drawing: hello.drawing, instance: hello.instance });
  await turn();
  expect(r.feeds.getStats().subscribers).toBe(0);
});

test("socket loss reopens the stream on a surviving pane; physical death creates one replacement", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  const hello = r.hello();
  const lost = r.surfaces.enroll(hello, r.stream);
  lost();
  await turn();
  expect(r.feeds.getStats().subscribers).toBe(0);
  expect(r.edge.open).toHaveBeenCalledTimes(1);
  r.surfaces.enroll(hello, r.stream);
  expect(r.feeds.getStats().subscribers).toBe(1);
  r.disappear();
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(2);
  expect(r.hello().instance).not.toEqual(hello.instance);
  r.observe();
  r.surfaces.enroll(hello, r.stream);
  expect(r.journal).toContain(
    "refused pane is not the managed drawing instance",
  );
  expect(r.feeds.getStats().subscribers).toBe(0);
  r.surfaces.enroll(r.hello(), r.stream);
  expect(r.feeds.getStats().subscribers).toBe(1);
});

test("a split that dies before enrollment reports once and never respawns on unrelated snapshots", async () => {
  const r = rig();
  jest.mocked(r.edge.open).mockImplementationOnce(async (_s, _h, instance) => ({
    drawing: "%2",
    instance,
  }));
  r.demand();
  await turn();
  r.observe(false);
  r.observe(false);
  r.surfaces.declare({ [a]: enabled });
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(1);
  expect(
    r.journal.filter((s) => s.includes("exited before it enrolled")),
  ).toHaveLength(1);
});

test("a source pane kept after Claude's process exited closes its bar as a pane that is gone does", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  r.surfaces.enroll(r.hello(), r.stream);
  expect(r.feeds.getStats().subscribers).toBe(1);
  const running = {
    shown: true,
    zoomed: false,
    mouse: true,
    process: { pid: 33, tty: "/dev/fixture" },
  };
  r.surfaces.observed(source.socket, {
    serverPid: 10,
    panes: new Map<string, PaneFacts>([
      [source.pane, { ...running, process: null }],
      ["%2", running],
    ]),
  });
  await turn();
  expect(r.journal).toContain("refused source pane closed");
  expect(r.feeds.getStats().subscribers).toBe(0);
});

test("confirmed release of the physical source removes its prior session membership immediately", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  r.surfaces.enroll(r.hello(), r.stream);
  expect(r.feeds.getStats().subscribers).toBe(1);
  r.surfaces.confirmed(source, null);
  expect(r.feeds.getStats().subscribers).toBe(0);
  expect(r.journal).toContain("refused source pane closed");
  r.disappear();
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  "a new confirmed report rediscovers an unacknowledged split (committed=%s)",
  async (committed) => {
    const r = rig();
    jest
      .mocked(r.edge.open)
      .mockImplementationOnce(async (_src, _host, instance) => {
        if (committed) r.setPhysical({ drawing: "%2", instance });
        throw new Error("split reply lost");
      });
    r.demand();
    await turn();
    expect(r.edge.open).toHaveBeenCalledTimes(1);
    const activity = r.clock.activity();
    expect(r.clock.pending()).toBe(0);
    r.clock.advance(60_000);
    await turn();
    expect(r.clock.activity()).toEqual(activity);
    expect(r.edge.open).toHaveBeenCalledTimes(1);
    const refused = jest.fn(async () => false);
    r.surfaces.retryOnReport(source, a, refused);
    await turn();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(r.edge.open).toHaveBeenCalledTimes(1);
    r.clock.advance(1000);
    const proof = Promise.withResolvers<boolean>();
    const verify = jest.fn(() => proof.promise);
    r.surfaces.retryOnReport(source, a, verify);
    r.surfaces.retryOnReport(source, a, verify);
    expect(verify).toHaveBeenCalledTimes(1);
    jest.mocked(r.edge.find).mockClear();
    proof.resolve(true);
    await turn();
    const firstLookup = jest.mocked(r.edge.find).mock.invocationCallOrder[0];
    expect(firstLookup).toBeDefined();
    expect(r.edge.open).toHaveBeenCalledTimes(committed ? 1 : 2);
    if (!committed)
      expect(firstLookup!).toBeLessThan(
        jest.mocked(r.edge.open).mock.invocationCallOrder[1]!,
      );
  },
);

test("switching off while a retry is being verified cancels its split", async () => {
  const r = rig();
  jest.mocked(r.edge.open).mockRejectedValueOnce(new Error("split reply lost"));
  r.demand();
  await turn();
  r.clock.advance(1000);
  const proof = Promise.withResolvers<boolean>();
  r.surfaces.retryOnReport(source, a, () => proof.promise);
  r.surfaces.declare({ [a]: off });
  proof.resolve(true);
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(1);
});

test("a snapshot's unfinished discovery can consume a report verified during its lookup", async () => {
  const r = rig();
  jest.mocked(r.edge.open).mockRejectedValueOnce(new Error("split reply lost"));
  r.demand();
  await turn();
  r.clock.advance(1000);
  const proof = Promise.withResolvers<boolean>();
  r.surfaces.retryOnReport(source, a, () => proof.promise);
  const found = Promise.withResolvers<null>();
  jest.mocked(r.edge.find).mockReturnValueOnce(found.promise);
  r.observe(false);
  proof.resolve(true);
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(1);
  found.resolve(null);
  await turn();
  expect(r.edge.open).toHaveBeenCalledTimes(2);
});

test("a window follows its session's pane only while the host sees that server at the socket", () => {
  const demands: Array<ReadonlyMap<SessionId, WindowDemand>> = [];
  const r = rig(undefined, (desired) => demands.push(desired));
  r.surfaces.declare({ [a]: { lane: "window" } });
  const demanded = () => demands.at(-1)!.get(a)![0]!.target;
  r.surfaces.observed(source.socket, { serverPid: 10, panes: new Map() });
  expect(demanded()).toEqual({ kind: "pane", pane: source });
  // The server the session's client ran on is gone, and `%1` is another's now:
  // the window says so, rather than asking for a tmux client the session has.
  r.surfaces.observed(source.socket, { serverPid: 11, panes: new Map() });
  expect(demanded()).toEqual({
    kind: "refused",
    reason: WINDOW_SERVER_REPLACED,
  });
});
