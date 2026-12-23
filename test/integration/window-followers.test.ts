import {
  autorun,
  compareStructural,
  observable,
  reaction,
  runInAction,
} from "mobx";
import {
  readServer,
  type ServerGeometry,
  type TmuxServerView,
  type ServerRead,
} from "../../src/daemon/pane-visibility";
import type { ObservationLoss } from "../../src/daemon/tmux-server-observer";
import { WindowFollowers } from "../../src/daemon/window-followers";
import type { PanelPresence } from "../../src/bar-window/panel-protocol";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { TmuxWindow, pane as tiled, serverOf } from "../helpers/tmux-window";

function followers() {
  const losses = observable.map<string, ObservationLoss>({}, { deep: false });
  const views = new Map<string, TmuxServerView>();
  const geometries = new Map<string, ServerGeometry>();
  const panels = new Map<string, ServerRead["panels"]>();
  const log = jest.fn(),
    configure = jest.fn(),
    readEarly = jest.fn();
  const windows = new WindowFollowers(
    log,
    true,
    {
      loss: (socket) => losses.get(socket),
      geometry: (socket) => geometries.get(socket) ?? null,
      view: (socket) => views.get(socket) ?? null,
      panels: (socket) => panels.get(socket) ?? null,
      readEarly,
    },
    configure,
  );
  function observe(socket: string, server: number, ...rows: string[]) {
    const read = readServer(
      [`B ${server}`, ...rows, "C $9 no-output", `E ${server}`].join("\t"),
    );
    if (read.kind !== "read") throw new Error(read.reason);
    views.set(socket, read.view);
    panels.set(socket, read.panels);
    if (read.geometry.kind === "ok")
      geometries.set(socket, read.geometry.value);
    else geometries.delete(socket);
    windows.tmuxMoved(socket);
  }
  return {
    windows,
    losses,
    views,
    geometries,
    log,
    configure,
    readEarly,
    observe,
  };
}

test("a session's panel asks for its rows before it shows, and no longer once it is reset, refused or gone", () => {
  const { windows } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b");
  const pane = { socket: "/tmp/tmux", pane: "%7", server: 7, truecolor: null };
  const follow = { target: { kind: "pane", hint: pane } } as const;
  const source = { session: a, generation: "gen", attachment: "a-1" };
  const asks = (rows: number) =>
    windows.geometry(a, { ...source, kind: "contentHeight", rows });
  windows.declare(new Map([[a, follow]]));
  expect(windows.rows(a)).toBe(0);
  // Nothing has said the panel is ready, so it shows nothing yet.
  asks(14);
  expect(windows.visible(a)).toBe(false);
  expect(windows.rows(a)).toBe(14);
  // Another session, with no panel of its own, asks for none.
  expect(windows.rows(b)).toBe(0);
  asks(2);
  expect(windows.rows(a)).toBe(2);
  // Shown, covered or hidden (the host hears a covered or returning panel
  // as hidden), the panel keeps its room; one that cannot present here
  // gives it up, and takes it back when it can.
  const rowsWhen = (state: PanelPresence) => {
    windows.geometry(a, { ...source, kind: "panelState", state, reason: "" });
    return windows.rows(a);
  };
  expect(
    (["ready", "covered", "hidden", "unavailable", "ready"] as const).map(
      rowsWhen,
    ),
  ).toEqual([2, 2, 2, 0, 2]);
  // A new attachment has measured nothing.
  windows.reset(a);
  expect(windows.rows(a)).toBe(0);
  asks(3);
  expect(windows.rows(a)).toBe(3);
  windows.declare(
    new Map([[a, { target: { kind: "refused", reason: "No pane" } }]]),
  );
  expect(windows.rows(a)).toBe(0);
  // The attachment survives refusal. Its height applies again on return.
  windows.declare(new Map([[a, follow]]));
  expect(windows.rows(a)).toBe(3);
  windows.declare(new Map());
  expect(windows.rows(a)).toBe(0);
  // Declared again, it starts from no measurement.
  windows.declare(new Map([[a, follow]]));
  expect(windows.rows(a)).toBe(0);
  windows.declare(new Map());
  windows.close();
});

test("an answer Claude took, of another height than its last in a followed pane, reads that pane's server early once", () => {
  const { windows, readEarly } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/tmux", pane: "%7", server: 7, truecolor: null };
  const follow = { target: { kind: "pane", hint: pane } } as const;
  // No follower stands on the pane, so no panel waits on its rows.
  windows.statuslineTaken(pane, 1);
  expect(readEarly).not.toHaveBeenCalled();
  windows.declare(new Map([[a, follow]]));
  // The first answer taken under a panel: where its rows stand is unread.
  windows.statuslineTaken(pane, 1);
  expect(readEarly.mock.calls).toEqual([
    [pane.socket, 'sid="a" pane=%7 rows=1 was=-'],
  ]);
  // The same height moves nothing, however many answers carry it and
  // whatever a read found of them.
  windows.statuslineTaken(pane, 1);
  windows.statuslineTaken(pane, 1);
  expect(readEarly).toHaveBeenCalledTimes(1);
  // A menu opens, and the footer grows.
  windows.statuslineTaken(pane, 14);
  expect(readEarly.mock.calls[1]).toEqual([
    pane.socket,
    'sid="a" pane=%7 rows=14 was=1',
  ]);
  // Another pane there, the same pane id on another server, and the server
  // that replaced this one are none of them the followed pane.
  windows.statuslineTaken({ ...pane, pane: "%8" }, 5);
  windows.statuslineTaken({ ...pane, socket: "/tmp/other" }, 5);
  windows.statuslineTaken({ ...pane, server: 8 }, 5);
  expect(readEarly).toHaveBeenCalledTimes(2);
  // A retiring follower's panel is leaving the pane.
  windows.declare(new Map());
  windows.statuslineTaken(pane, 5);
  expect(readEarly).toHaveBeenCalledTimes(2);
  // The follower that replaces it has heard of no answer there.
  windows.declare(new Map([[a, follow]]));
  windows.statuslineTaken(pane, 14);
  expect(readEarly.mock.calls[2]).toEqual([
    pane.socket,
    'sid="a" pane=%7 rows=14 was=-',
  ]);
  windows.declare(new Map());
  windows.close();
});

test("the rows the host reads printed in a followed pane are logged once for each change of them", () => {
  const { windows, geometries, log } = followers();
  const a = sessionIdOf("a");
  const window = new TmuxWindow(tiled("%1", 40));
  const hint = {
    socket: "/tmp/one",
    pane: "%1",
    server: serverOf(window).serverPid,
    truecolor: null,
  };
  windows.declare(new Map([[a, { target: { kind: "pane", hint } }]]));
  // The host's read of the pane's server finds `sample` where tmux looks for
  // the statusline's marks in the pane.
  const read = (sample: string) => {
    geometries.set(hint.socket, footerOf(window, sample));
    windows.tmuxMoved(hint.socket);
  };
  // One row at the pane's foot, read twice, then a menu's fourteen.
  read("40:0:40");
  read("40:0:40");
  read("27:0:40");
  // Copy mode hides the rows, and a server whose layout the host cannot read
  // leaves none to say.
  read("-");
  geometries.clear();
  windows.tmuxMoved(hint.socket);
  expect(printed(log)).toEqual([
    // The follower's first line reads its pane before any move there.
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
    ["info", 'window sid="a" pane=%1 printed rows=1 top=39 via=poll'],
    ["info", 'window sid="a" pane=%1 printed rows=14 top=26 via=poll'],
    ["info", 'window sid="a" pane=%1 printed none sample=-'],
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
  ]);
});

// The lines that say what a follower's pane prints.
const printed = (log: jest.Mock) =>
  log.mock.calls.filter(([, line]) => / printed /.test(line));

// The server as the host reads it, with `sample` where tmux looks for the marks in
// every pane.
function footerOf(window: TmuxWindow, sample: string): ServerGeometry {
  const server = serverOf(window);
  return {
    ...server,
    panes: new Map(
      [...server.panes].map(([id, place]) => [
        id,
        { ...place, footer: sample },
      ]),
    ),
  };
}

test("a follower logs the rows its pane prints as it starts, before any move there", () => {
  const { windows, geometries, log } = followers();
  const a = sessionIdOf("a");
  const window = new TmuxWindow(tiled("%1", 40));
  const hint = {
    socket: "/tmp/one",
    pane: "%1",
    server: serverOf(window).serverPid,
    truecolor: null,
  };
  // The host has read the server before the follower starts: fourteen rows printed.
  geometries.set(hint.socket, footerOf(window, "27:0:40"));
  windows.declare(new Map([[a, { target: { kind: "pane", hint } }]]));
  expect(printed(log)).toEqual([
    ["info", 'window sid="a" pane=%1 printed rows=14 top=26 via=poll'],
  ]);
});

test("a lost observer of the session's server shows while the host holds the loss, whatever the follower says", () => {
  const { windows, losses, log } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  const said = (reason: string) =>
    windows.geometry(a, {
      session: a,
      generation: "1",
      attachment: "a",
      kind: "panelState",
      state: reason ? "unavailable" : "hidden",
      reason,
    });
  // What draws the bar reads the issue and follows it.
  const seen: string[] = [];
  const stop = autorun(() => seen.push(windows.issue(a)));
  const exited = { kind: "failed", reason: "server exited" } as const;
  runInAction(() => losses.set("/tmp/one", exited));
  const lost = "The host cannot observe this tmux server: server exited";
  said("");
  runInAction(() => losses.set("/tmp/other", exited));
  runInAction(() => losses.delete("/tmp/one"));
  said("Needs Accessibility");
  expect(seen).toEqual(["", lost, "", "Needs Accessibility"]);
  expect(log.mock.calls).toEqual([
    ["info", 'window sid="a" presence=measuring was=none why="the window follows the session"'],
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
    ["warn", `window sid="a" ${lost}`],
    ["info", `window sid="a" presence=hidden was=measuring why="the panel says so"`],
    ["info", `window sid="a" ready`],
    [
      "info",
      `window sid="a" presence=unavailable was=hidden why="Needs Accessibility"`,
    ],
    ["warn", `window sid="a" Needs Accessibility`],
  ]);
  stop();
});

test("the host's defect in reading the session's server stays off the bar, whose issue is the follower's", () => {
  const { windows, losses, log } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  windows.geometry(a, {
    session: a,
    generation: "1",
    attachment: "a",
    kind: "panelState",
    state: "unavailable",
    reason: "Needs Accessibility",
  });
  runInAction(() =>
    losses.set("/tmp/one", {
      kind: "defect",
      reason: "unrecognized tmux snapshot row",
    }),
  );
  expect(windows.issue(a)).toBe("Needs Accessibility");
  expect(log.mock.calls).toEqual([
    ["info", 'window sid="a" presence=measuring was=none why="the window follows the session"'],
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
    [
      "info",
      `window sid="a" presence=unavailable was=measuring why="Needs Accessibility"`,
    ],
    ["warn", `window sid="a" Needs Accessibility`],
  ]);
});

test("the servers followers lay out on are observable, so the host observes them whatever changed a demand", () => {
  const { windows } = followers();
  const a = sessionIdOf("a");
  const one = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  const seen: string[][] = [];
  const stop = reaction(
    () => windows.sockets(),
    (sockets) => seen.push([...sockets]),
    { equals: compareStructural },
  );
  windows.declare(new Map([[a, { target: { kind: "pane", hint: one } }]]));
  windows.declare(new Map([[a, { target: { kind: "pane", hint: one } }]]));
  windows.declare(
    new Map([
      [a, { target: { kind: "pane", hint: { ...one, socket: "/tmp/two" } } }],
    ]),
  );
  expect(seen).toEqual([["/tmp/one"], ["/tmp/two"]]);
  stop();
});

test("a demand for one session re-derives no other session's issue", () => {
  const { windows } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b");
  const one = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  const two = { socket: "/tmp/two", pane: "%2", server: 7, truecolor: null };
  let derived = 0;
  const stop = autorun(() => {
    windows.issue(a);
    derived++;
  });
  windows.declare(new Map([[a, { target: { kind: "pane", hint: one } }]]));
  expect(derived).toBe(2);
  windows.declare(
    new Map([
      [a, { target: { kind: "pane", hint: one } }],
      [b, { target: { kind: "pane", hint: two } }],
    ]),
  );
  windows.declare(
    new Map([
      [a, { target: { kind: "pane", hint: one } }],
      [b, { target: { kind: "pane", hint: two } }],
    ]),
  );
  expect(derived).toBe(2);
  stop();
});

const pane = { socket: "/one", server: 7, pane: "%7", truecolor: null };
const session = sessionIdOf("one");
const attachment = { session, generation: "g", attachment: "a" };
const client = { pid: 20, tty: "/dev/ttys2" };
const active = {
  kind: "panelAvailability",
  ...attachment,
  availability: { ...client, state: "visible", columns: 90, rows: 30 },
} as const;
const content = { ...attachment, kind: "contentHeight", rows: 2 } as const;
const clientRows = [
  "C $2 terminal",
  "K /dev/ttys2|20|$2|@1|0|7|3|top|2|42",
  "K /dev/ttys3|30|$3|@1|0|0|0|bottom|off|43",
];
const panes = [
  "W @1|b25d,87x24,0,0{7x24,0,0,7,79x24,8,0,8}|",
  "P %7 $1 1 0 1 1 10 /dev/ttys1",
  "L %7|$1|@1|7|0|7|24|0|1|1|",
  "R %7 22:0:23",
  "P %8 $1 1 0 0 1 11 /dev/ttys4",
  "L %8|$1|@1|15|0|72|24|0|0|1|",
  "R %8 18:0:19",
];
const demand = (hint = pane) =>
  new Map([[session, { target: { kind: "pane", hint } } as const]]);
const inset = {
  kind: "layout",
  placement: "inset",
  ...client,
  column: 0,
  row: 20,
  width: 7,
  height: 2,
};
const hidden = { kind: "layout", placement: "hidden" };

test("one attachment keeps its measured client on a pane change, and a fresh attachment gets its own measurements", () => {
  const { windows, observe, configure } = followers();
  windows.declare(demand());
  windows.geometry(session, content);
  observe(pane.socket, 7, ...panes, ...clientRows);
  expect(configure).toHaveBeenCalledWith(session, {
    kind: "clients",
    clients: [{ pid: 30, tty: "/dev/ttys3" }, client],
  });
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  windows.geometry(session, {
    ...attachment,
    kind: "panelState",
    state: "ready",
    reason: "",
  });
  expect(windows.visible(session)).toBe(true);
  windows.declare(demand({ ...pane, pane: "%8" }));
  expect(configure).toHaveBeenLastCalledWith(session, {
    ...inset,
    column: 8,
    row: 16,
    width: 72,
  });
  configure.mockClear();
  windows.declare(demand({ ...pane, pane: "%8" }));
  windows.tmuxMoved("/other");
  expect(configure).not.toHaveBeenCalled();
  windows.reset(session);
  expect(configure).toHaveBeenCalledWith(
    session,
    expect.objectContaining({
      kind: "clients",
      clients: expect.arrayContaining([client]),
    }),
  );
  expect(configure).toHaveBeenLastCalledWith(session, hidden);
  windows.geometry(session, content);
  expect(configure).toHaveBeenLastCalledWith(session, hidden);
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, {
    ...inset,
    column: 8,
    row: 16,
    width: 72,
  });
});

test("a lost or unreadable snapshot hides placement and a fresh reading restores it without reusing stale measurements", () => {
  const { windows, observe, configure, views } = followers();
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.declare(demand());
  windows.geometry(session, content);
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  views.clear();
  windows.tmuxMoved(pane.socket);
  expect(configure).toHaveBeenLastCalledWith(session, hidden);
  observe(pane.socket, 7, ...panes, ...clientRows);
  expect(configure).toHaveBeenLastCalledWith(
    session,
    expect.objectContaining({ kind: "clients" }),
  );
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  observe(pane.socket, 7, ...panes, "K bad|42");
  expect(configure).toHaveBeenLastCalledWith(session, hidden);
  windows.geometry(session, {
    ...attachment,
    kind: "panelState",
    state: "hidden",
    reason: "",
  });
  expect(windows.issue(session)).toMatch(/incomplete client/);
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.geometry(session, active);
  expect(windows.issue(session)).toBe("");
  expect(configure).toHaveBeenLastCalledWith(session, inset);
});

test("a new split can arrive after demand, but only its own session can reclaim a closed pane", () => {
  const { windows, observe, configure } = followers();
  observe(pane.socket, 7, ...clientRows);
  windows.declare(demand());
  windows.geometry(session, content);
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  observe(pane.socket, 7, ...clientRows, "P %7 $1 1 0 1 1 - /dev/ttys1");
  expect(windows.issue(session)).toMatch(/closed/);
  expect(windows.rows(session)).toBe(0);
  windows.heardFrom(session, pane);
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.heardFrom(sessionIdOf("other"), pane);
  windows.heardFrom(session, { ...pane, pane: "%8" });
  expect(windows.issue(session)).toMatch(/closed/);
  expect(configure).toHaveBeenLastCalledWith(session, hidden);
  windows.heardFrom(session, pane);
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  expect(windows.issue(session)).toBe("");
  observe(pane.socket, 8, ...panes, ...clientRows);
  expect(configure).toHaveBeenLastCalledWith(session, hidden);
  expect(windows.issue(session)).toMatch(/server was replaced/);
});

test("a refused target can return on the same attachment without another height report", () => {
  const { windows, observe, configure } = followers();
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.declare(demand());
  windows.geometry(session, content);
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  windows.declare(
    new Map([[session, { target: { kind: "refused", reason: "No pane" } }]]),
  );
  expect(windows.rows(session)).toBe(0);
  windows.declare(demand());
  windows.geometry(session, active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
});
