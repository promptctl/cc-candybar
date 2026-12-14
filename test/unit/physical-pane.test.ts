import type { PaneFacts, PaneTile } from "../../src/daemon/pane-visibility";
import { DeclaredSurfaces } from "../../src/daemon/declared-bar-panes";
import { StripSplits } from "../../src/daemon/strip-splits";
import type { BarPaneEdge, ManagedPane } from "../../src/daemon/lane-setup";
import type { PaneHello, PaneStream } from "../../src/daemon/pane-subscription";
import { FrameFeeds } from "../../src/daemon/frame-feed";
import {
  followingOf,
  type Viewers,
} from "../../src/renderer-interface/interface";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { heldClock } from "../helpers/held-clock";
import {
  WINDOW_SERVER_REPLACED,
  type WindowDemand,
} from "../../src/daemon/window-followers";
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
  bundle: "/test/bundle",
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
      async (_src, _host, instance) =>
        (physical = { drawing: "%2", instance }),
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
  const strips = new StripSplits((_level, msg) => journal.push(msg));
  const surfaces = new DeclaredSurfaces({
    clock,
    host,
    edge,
    log: (_level, msg) => journal.push(msg),
    paneOf: () => ({ kind: "pane", hint: source }),
    windows,
    interest: () => () => {},
    inPane: (_src, act) => act(),
    subscribe: (sid, sub, replaces) => feeds.subscribe(sid, sub, replaces),
    announce: () => feeds.announce(),
    strips,
  });
  // Claude's pane and the bar pane split off below it, each this many rows,
  // unless the bar pane is moved, or floats (null).
  const observe = (
    withDrawing = true,
    shown = true,
    zoomed = false,
    mouse = true,
    rows = { source: 30, drawing: 1 },
    moved: Partial<PaneTile> | null = {},
  ) => {
    const fact = {
      shown,
      zoomed,
      mouse,
      process: { pid: 33, tty: "/dev/fixture" },
    };
    const column = { window: "@1", left: 0, width: 80 };
    const panes = new Map<string, PaneFacts>([
      [source.pane, { ...fact, tile: { ...column, top: 0, height: rows.source } }],
    ]);
    if (withDrawing)
      panes.set("%2", {
        ...fact,
        tile: moved && {
          ...column,
          top: rows.source + 1,
          height: rows.drawing,
          ...moved,
        },
      });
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
    strips,
    observe,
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

test("the physical split is recoverable before the host gets its reply; a hanging-up hello cannot create another", async () => {
  const r = rig();
  let reply!: (v: ManagedPane) => void;
  jest
    .mocked(r.edge.open)
    .mockImplementationOnce(async (_s, _h, instance) => {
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
  jest
    .mocked(r.edge.open)
    .mockImplementationOnce(async (_s, _h, instance) => ({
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
    tile: { window: "@1", left: 0, top: 0, width: 80, height: 10 },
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

test("the rows a bar pane and Claude's pane divide hold still as the bar pane's height moves", async () => {
  const r = rig();
  r.demand();
  await turn();
  r.observe();
  expect(r.strips.of(a)).toBeUndefined();
  r.surfaces.enroll(r.hello(), r.stream);
  expect(r.strips.of(a)).toBe(31);
  // The bar pane grew to its frame, taking its rows from Claude's pane.
  r.observe(true, true, false, true, { source: 11, drawing: 20 });
  expect(r.strips.of(a)).toBe(31);
  expect(r.journal).toContain(
    `strip lane=pane sid=${JSON.stringify(a)} splitRows=31`,
  );
  // A zoom shows one pane whole, so neither takes the other's rows.
  r.observe(true, true, true);
  expect(r.strips.of(a)).toBeUndefined();
  r.observe();
  expect(r.strips.of(a)).toBe(31);
  // A server the host cannot read now leaves the strip where it stood.
  r.surfaces.observed(source.socket, null);
  expect(r.strips.of(a)).toBe(31);
  // A bar pane moved out from under Claude's pane takes none of its rows:
  // into another window, below a pane split between the two, or floating
  // over the tiles where it sits.
  r.observe(true, true, false, true, undefined, { window: "@2" });
  expect(r.strips.of(a)).toBeUndefined();
  r.observe(true, true, false, true, undefined, { top: 40 });
  expect(r.strips.of(a)).toBeUndefined();
  r.observe();
  expect(r.strips.of(a)).toBe(31);
  r.observe(true, true, false, true, undefined, null);
  expect(r.strips.of(a)).toBeUndefined();
  r.observe();
  expect(r.strips.of(a)).toBe(31);
  // A bar pane that stops drawing the session holds none of its rows.
  r.surfaces.declare({ [a]: off, [b]: enabled });
  expect(r.strips.of(a)).toBeUndefined();
  expect(r.journal).toContain(
    `strip lane=pane sid=${JSON.stringify(a)} splitRows=-`,
  );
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
  const demanded = () => demands.at(-1)!.get(a)!.target;
  r.surfaces.observed(source.socket, { serverPid: 10, panes: new Map() });
  expect(demanded()).toEqual({ kind: "pane", hint: source });
  // The server the session's client ran on is gone, and `%1` is another's now:
  // the window says so, rather than asking for a tmux client the session has.
  r.surfaces.observed(source.socket, { serverPid: 11, panes: new Map() });
  expect(demanded()).toEqual({ kind: "refused", reason: WINDOW_SERVER_REPLACED });
});
