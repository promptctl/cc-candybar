import {
  autorun,
  compareStructural,
  computed,
  observable,
  reaction,
  runInAction,
} from "mobx";
import { clientKey } from "../../src/bar-window/availability";
import { BLANK, ROW_MARKS } from "../../src/render/row-marks";
import {
  panelLayout,
  type Placed,
  type Selection,
} from "../../src/daemon/bar-selection";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import {
  readServer,
  type ServerGeometry,
  type TmuxServerView,
  type ServerRead,
} from "../../src/daemon/pane-visibility";
import {
  WINDOW_SERVER_REPLACED,
  WindowFollowers,
} from "../../src/daemon/window-followers";
import type { PanelPresence } from "../../src/bar-window/panel-protocol";
import { WindowDemands } from "../../src/daemon/window-demand";
import {
  DEFAULT_RENDERER_NAME,
  engineInstance,
} from "../../src/daemon/foundations/renderer-name";
import { PanelHandoffs } from "../../src/daemon/panel-handoff";
import { panelPresentation } from "../../src/daemon/panel-presentation";
import { heldClock } from "../helpers/held-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { TmuxWindow, pane as tiled, serverOf } from "../helpers/tmux-window";

// [LAW:behavior-not-structure] These tests are about where a follower places
// its panel. The selection that gates it is its own suite's; this stand-in
// binds the display to the focused session, else the first session declared,
// and gives the bar to the first session whose rows are on screen.
function firstPlaced(
  demands: WindowDemands,
  focus: { get(): SessionId | null },
) {
  const placed = observable.map<SessionId, Placed>({}, { deep: false });
  const answer = computed((): Selection => {
    for (const [session, { placement }] of placed)
      if (placement.kind === "inset")
        return {
          kind: "selected",
          session,
          pid: 1,
          layout: placement.layout,
          by: "claude",
        };
    return { kind: "none", why: "no-evidence" };
  });
  return {
    place: (session: SessionId, at: Placed) =>
      runInAction(() => placed.set(session, at)),
    forget: (session: SessionId) => runInAction(() => placed.delete(session)),
    layoutFor: (session: SessionId) =>
      panelLayout(session, placed.get(session), answer.get()),
    bound: () => focus.get() ?? demands.sessions()[0] ?? null,
  };
}

function followers() {
  const views = new Map<string, TmuxServerView>();
  const geometries = new Map<string, ServerGeometry>();
  const panels = new Map<string, ServerRead["panels"]>();
  const log = jest.fn(),
    configure = jest.fn();
  const demands = new WindowDemands(true);
  const focus = observable.box<SessionId | null>(null);
  const windows = new WindowFollowers(
    log,
    demands,
    {
      geometry: (socket) => geometries.get(socket) ?? null,
      view: (socket) => views.get(socket) ?? null,
      panels: (socket) => panels.get(socket) ?? null,
    },
    configure,
    firstPlaced(demands, focus),
  );
  // The display, as the host's channel is to the followers: it watches the
  // bound session's clients and reports each one it stops watching.
  reaction(
    () => windows.watching()?.clients ?? [],
    (clients, before) => {
      const kept = new Set(clients.map(clientKey));
      windows.unobserved(before.filter((c) => !kept.has(clientKey(c))));
    },
    { equals: compareStructural },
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
    focus: (session: SessionId) => runInAction(() => focus.set(session)),
    views,
    geometries,
    log,
    configure,
    observe,
  };
}

test("a session's panel asks for its rows before it shows, and no longer once it is reset, refused or gone", () => {
  const { windows } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b");
  const pane = { socket: "/tmp/tmux", pane: "%7", server: 7, truecolor: null };
  const follow = { target: { kind: "pane", pane: pane } } as const;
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
  // Its demand gone, the display detaches its attachment. Declared again, it
  // starts from no measurement.
  windows.reset(a);
  windows.declare(new Map([[a, follow]]));
  expect(windows.rows(a)).toBe(0);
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
  windows.declare(new Map([[a, { target: { kind: "pane", pane: hint } }]]));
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
  windows.declare(new Map([[a, { target: { kind: "pane", pane: hint } }]]));
  expect(printed(log)).toEqual([
    ["info", 'window sid="a" pane=%1 printed rows=14 top=26 via=poll'],
  ]);
});

test("a panel that cannot present says why as the window's issue, followed and logged as it changes", () => {
  const { windows, log } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", pane: pane } }]]));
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
  said("Needs Accessibility");
  said("");
  expect(seen).toEqual(["", "Needs Accessibility", ""]);
  expect(log.mock.calls).toEqual([
    ["info", 'window bound sid="a" pane=%1'],
    [
      "info",
      'window sid="a" presence=measuring was=none why="the display is bound to it"',
    ],
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
    [
      "info",
      `window sid="a" presence=unavailable was=measuring why="Needs Accessibility"`,
    ],
    ["warn", `window sid="a" Needs Accessibility`],
    [
      "info",
      `window sid="a" presence=hidden was=unavailable why="the panel says so"`,
    ],
    ["info", `window sid="a" ready`],
  ]);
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
  windows.declare(new Map([[a, { target: { kind: "pane", pane: one } }]]));
  const afterA = derived;
  windows.declare(
    new Map([
      [a, { target: { kind: "pane", pane: one } }],
      [b, { target: { kind: "pane", pane: two } }],
    ]),
  );
  windows.declare(
    new Map([
      [a, { target: { kind: "pane", pane: one } }],
      [b, { target: { kind: "pane", pane: two } }],
    ]),
  );
  expect(derived).toBe(afterA);
  stop();
});

const pane = { socket: "/one", server: 7, pane: "%7", truecolor: null };
const session = sessionIdOf("one");
const attachment = { session, generation: "g", attachment: "a" };
const client = { pid: 20, tty: "/dev/ttys2" };
// What the display sees of the client.
const active = {
  kind: "displayAvailability",
  generation: "g",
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
const following = (hint = pane) =>
  ({ target: { kind: "pane", pane: hint } }) as const;
const demand = (hint = pane) => new Map([[session, following(hint)]]);
const inset = {
  kind: "layout",
  placement: "inset",
  ...client,
  column: 0,
  row: 20,
  width: 7,
  height: 2,
};
const hidden = (reason: unknown) => ({
  kind: "layout",
  placement: "hidden",
  reason,
});

test("a menu's expansion held across a focus switch changes nothing of the other conversation, a conversation the display returns to reserves no rows its old panel measured, and its bar covers only the rows Claude prints for it", () => {
  const { windows, observe, configure, focus } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b");
  const web = engineInstance(DEFAULT_RENDERER_NAME, "webkit");
  const handoffs = new PanelHandoffs({
    clock: heldClock(new Date(0)),
    seed: () => 1,
    visible: (to) => windows.visible(to),
    printed: () => null,
    terminal: () => undefined,
    send: () => {},
    released: () => {},
  });
  // What the WebKit renderer's panel reports, as its channel delivers it.
  const shown = panelPresentation(web, handoffs, windows);
  // The display binds a session, and a switch keeps only that session's.
  const bind = (to: SessionId) => {
    focus(to);
    handoffs.bind(to);
  };
  const at = (id: string) => following({ ...pane, pane: id });
  const report = (to: SessionId) => ({ ...attachment, session: to });
  const measured = (to: SessionId, rows: number) =>
    shown.geometry({ ...report(to), kind: "contentHeight", rows });
  const ready = (to: SessionId) =>
    shown.geometry({
      ...report(to),
      kind: "panelState",
      state: "ready",
      reason: "",
    });
  // The rows tmux finds marked in each pane: `first:0:last`, from 1.
  const printed = (inA: string, inB: string) =>
    observe(
      pane.socket,
      7,
      ...panes.map((row) =>
        row.startsWith("R %7")
          ? `R %7 ${inA}`
          : row.startsWith("R %8")
            ? `R %8 ${inB}`
            : row,
      ),
      ...clientRows,
    );
  const told = (to: SessionId) =>
    configure.mock.calls.filter(([session]) => session === to).at(-1)?.[1];
  windows.declare(
    new Map([
      [a, at("%7")],
      [b, at("%8")],
    ]),
  );
  bind(a);
  printed("22:0:23", "18:0:19");
  windows.observed(active);
  measured(a, 2);
  ready(a);
  expect(told(a)).toEqual(inset);
  // A switches into the terminal: the WebKit renderer keeps A's panel.
  handoffs.selected(a, web, "window", "statusline");
  expect(handoffs.owner(a)).toBe(web);
  // A's menu opens. Its twelve rows are measured, but the report is held,
  // so Claude still prints A's two rows; focus moves to B meanwhile. The
  // switch ends, moving A's panel off the WebKit renderer, before that
  // renderer detaches A's attachment and its held report with it.
  bind(b);
  expect(handoffs.owner(a)).toBeUndefined();
  expect(told(a)).toEqual(hidden("The display moved to another session"));
  expect(windows.rows(a)).toBe(0);
  const calls = configure.mock.calls.length;
  shown.reset(a);
  expect(configure.mock.calls.length).toBe(calls);
  measured(b, 2);
  ready(b);
  const bShown = { ...inset, row: 16, column: 8, width: 72 };
  expect(told(b)).toEqual(bShown);
  expect(windows.rows(b)).toBe(2);
  // Back on A, whose menu is still open. Until its new attachment measures,
  // A reserves nothing: not the two rows its old panel measured.
  bind(a);
  expect(told(b)).toEqual(hidden("The display moved to another session"));
  expect(windows.rows(a)).toBe(0);
  shown.reset(a);
  expect(windows.rows(a)).toBe(0);
  // The new attachment measures twelve rows; Claude has room for seven and
  // prints them, and the bar covers exactly those seven, scrolling the rest.
  measured(a, 12);
  ready(a);
  expect(windows.rows(a)).toBe(12);
  printed("17:0:23", "18:0:19");
  expect(told(a)).toEqual({ ...inset, row: 15, height: 7 });
  // The menu closes: the bar asks for two rows, and once Claude prints them
  // the bar covers those two again.
  measured(a, 2);
  expect(windows.rows(a)).toBe(2);
  printed("22:0:23", "18:0:19");
  expect(told(a)).toEqual(inset);
  handoffs.close();
  windows.declare(new Map());
  windows.close();
});

test("the display keeps what it saw of its client across a pane change and a fresh attachment, until it stops watching", () => {
  const { windows, observe, configure } = followers();
  windows.declare(demand());
  windows.geometry(session, content);
  observe(pane.socket, 7, ...panes, ...clientRows);
  // The display watches the window's clients, and hears that tmux reads
  // their statusline rows.
  expect(windows.watching()).toEqual({
    session,
    clients: [
      { pid: 30, tty: "/dev/ttys3", statusline: "tmux" },
      { ...client, statusline: "tmux" },
    ],
  });
  windows.observed(active);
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
  // A fresh attachment has measured nothing of its content, and the display
  // still sees the client it watched.
  windows.reset(session);
  expect(configure).toHaveBeenLastCalledWith(
    session,
    hidden("Claude's statusline is not printed in its pane"),
  );
  windows.geometry(session, content);
  expect(configure).toHaveBeenLastCalledWith(session, {
    ...inset,
    column: 8,
    row: 16,
    width: 72,
  });
  // A display that stops watching the client ends what it saw there.
  windows.unobserved([client]);
  expect(configure).toHaveBeenLastCalledWith(
    session,
    hidden("No terminal shows Claude's statusline"),
  );
});

test("a lost or unreadable snapshot hides placement and a fresh reading restores it without reusing stale measurements", () => {
  const { windows, observe, configure, views } = followers();
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.declare(demand());
  windows.geometry(session, content);
  windows.observed(active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  views.clear();
  windows.tmuxMoved(pane.socket);
  expect(configure).toHaveBeenLastCalledWith(
    session,
    hidden("The host is not hearing Claude's tmux server"),
  );
  observe(pane.socket, 7, ...panes, ...clientRows);
  expect(configure).toHaveBeenLastCalledWith(
    session,
    hidden("No terminal shows Claude's statusline"),
  );
  windows.observed(active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  observe(pane.socket, 7, ...panes, "K bad|42");
  expect(configure).toHaveBeenLastCalledWith(
    session,
    hidden(expect.stringMatching(/incomplete client/)),
  );
  windows.geometry(session, {
    ...attachment,
    kind: "panelState",
    state: "hidden",
    reason: "",
  });
  expect(windows.issue(session)).toMatch(/incomplete client/);
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.observed(active);
  expect(windows.issue(session)).toBe("");
  expect(configure).toHaveBeenLastCalledWith(session, inset);
});

test("a new split can arrive after demand, but only its own session can reclaim a closed pane", () => {
  const { windows, observe, configure } = followers();
  observe(pane.socket, 7, ...clientRows);
  windows.declare(demand());
  windows.geometry(session, content);
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.observed(active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  observe(pane.socket, 7, ...clientRows, "P %7 $1 1 0 1 1 - /dev/ttys1");
  expect(windows.issue(session)).toMatch(/closed/);
  expect(windows.rows(session)).toBe(0);
  windows.heardFrom(session, pane);
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.heardFrom(sessionIdOf("other"), pane);
  windows.heardFrom(session, { ...pane, pane: "%8" });
  expect(windows.issue(session)).toMatch(/closed/);
  expect(configure).toHaveBeenLastCalledWith(
    session,
    hidden("Claude's tmux pane closed"),
  );
  windows.heardFrom(session, pane);
  windows.observed(active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  expect(windows.issue(session)).toBe("");
  observe(pane.socket, 8, ...panes, ...clientRows);
  expect(configure).toHaveBeenLastCalledWith(
    session,
    hidden(WINDOW_SERVER_REPLACED),
  );
  expect(windows.issue(session)).toMatch(/server was replaced/);
});

test("a refused target can return on the same attachment without another height report", () => {
  const { windows, observe, configure } = followers();
  observe(pane.socket, 7, ...panes, ...clientRows);
  windows.declare(demand());
  windows.geometry(session, content);
  windows.observed(active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
  windows.declare(
    new Map([[session, { target: { kind: "refused", reason: "No pane" } }]]),
  );
  expect(windows.rows(session)).toBe(0);
  windows.declare(demand());
  windows.observed(active);
  expect(configure).toHaveBeenLastCalledWith(session, inset);
});

// Claude prints on its own terminal, which the window helper reads.
describe("a follower of Claude's own terminal", () => {
  const screen = { kind: "terminal", pid: 20, tty: "/dev/ttys2" } as const;
  const atScreen = new Map([[session, { target: screen }]]);
  const measured = (rows: number) =>
    ({
      ...active,
      availability: { ...active.availability, rows },
    }) as const;
  const printed = (
    served: number,
    marks: ReadonlyArray<{ row: number; mark: string }>,
    from = client,
    failure: string | null = null,
  ) =>
    ({
      kind: "displayPrinted",
      generation: "g",
      printed: { ...from, marks, served, failure },
    }) as const;
  // Two poll rows at the screen's rows 27 and 28.
  const footer = [
    { row: 27, mark: ROW_MARKS.poll },
    { row: 27, mark: BLANK },
    { row: 28, mark: ROW_MARKS.end },
    { row: 28, mark: BLANK },
  ];
  // The ask a screen read was last sent to the helper with.
  const lastAsk = (configure: jest.Mock): number => {
    const asks = configure.mock.calls
      .map(([, command]) => command)
      .filter((command) => command.kind === "readRows");
    if (!asks.length) throw new Error("no read asked");
    return asks[asks.length - 1].seq;
  };

  test("places its panel over the rows the screen shows marked, across the terminal's width", () => {
    const { windows, configure } = followers();
    // Nothing reads a terminal's screen before its session takes the window,
    // so a move from the juiced statusline finds no rows to animate from.
    expect(windows.printed(screen)).toBeNull();
    windows.declare(atScreen);
    // The helper hears that it reads this client's rows itself.
    expect(windows.watching()).toEqual({
      session,
      clients: [{ ...client, statusline: "screen" }],
    });
    windows.geometry(session, content);
    windows.observed(measured(30));
    expect(configure).toHaveBeenLastCalledWith(
      session,
      hidden("Claude's terminal screen has not been read yet"),
    );
    // A read that finds no marks is a different fact from no read.
    windows.observed(printed(0, []));
    expect(configure).toHaveBeenLastCalledWith(
      session,
      hidden("Claude's statusline is not on its terminal's screen"),
    );
    windows.observed(printed(0, footer));
    expect(configure).toHaveBeenLastCalledWith(session, {
      ...inset,
      row: 27,
      width: 90,
      height: 2,
    });
    expect(windows.printed(screen)).toEqual({
      via: "poll",
      top: 27,
      rows: 2,
    });
    // Marks below the measured grid are a measurement that failed.
    windows.observed(measured(28));
    expect(windows.issue(session)).toBe(
      "Claude's statusline is outside the terminal viewport",
    );
  });

  test("marks above the grid are a failed measurement, not rows out of view", () => {
    const { windows } = followers();
    windows.declare(atScreen);
    windows.geometry(session, content);
    windows.observed(measured(30));
    windows.observed(
      printed(0, [
        { row: -1, mark: ROW_MARKS.poll },
        { row: -1, mark: BLANK },
        { row: 0, mark: ROW_MARKS.end },
        { row: 0, mark: BLANK },
      ]),
    );
    expect(windows.issue(session)).toBe(
      "Claude's statusline is outside the terminal viewport",
    );
  });

  test("a read the helper could not make shows why, and the next read clears it", () => {
    const { windows, configure } = followers();
    windows.declare(atScreen);
    windows.geometry(session, content);
    windows.observed(measured(30));
    const heard = windows.readScreen(screen, "a take");
    const seq = lastAsk(configure);
    windows.observed(
      printed(
        seq,
        [],
        client,
        "Accessibility could not read Terminal's screen text",
      ),
    );
    // The failed read still answers the ask: nothing waits on it unseen.
    expect(heard()).toBe(true);
    expect(windows.issue(session)).toBe(
      "Accessibility could not read Terminal's screen text",
    );
    windows.observed(printed(seq, footer));
    expect(windows.issue(session)).toBe("");
    expect(configure).toHaveBeenLastCalledWith(session, {
      ...inset,
      row: 27,
      width: 90,
      height: 2,
    });
  });

  // [LAW:parse-dont-validate] The helper is generated with the mark table, so
  // a cell outside it is a helper built from other sources, named as such.
  test("a cell the helper reports that is no cell of a mark fails the read", () => {
    const { windows } = followers();
    windows.declare(atScreen);
    windows.geometry(session, content);
    windows.observed(measured(30));
    windows.observed(printed(0, [...footer, { row: 29, mark: "\u2007" }]));
    expect(windows.issue(session)).toBe(
      "the window helper reported U+2007 as a row mark",
    );
  });

  test("a read ticket is served by a read the helper began after it, whichever attachment made it", () => {
    const { windows, configure } = followers();
    windows.declare(atScreen);
    const heard = windows.readScreen(screen, "a take");
    const seq = lastAsk(configure);
    // A read the helper began before the ask serves nothing.
    windows.observed(printed(seq - 1, footer));
    expect(heard()).toBe(false);
    // The attachment is replaced: the new one hears the outstanding ask.
    configure.mockClear();
    windows.reset(session);
    expect(configure).toHaveBeenCalledWith(session, { kind: "readRows", seq });
    windows.observed(printed(seq, footer));
    expect(heard()).toBe(true);
  });

  test("an ask made before any follower reads the site is sent to the first that does", () => {
    const { windows, configure } = followers();
    const heard = windows.readScreen(screen, "a take");
    expect(configure).not.toHaveBeenCalled();
    windows.declare(atScreen);
    const seq = lastAsk(configure);
    windows.observed(printed(seq, footer));
    expect(heard()).toBe(true);
  });

  test("a report from a read begun before the latest served one replaces nothing", () => {
    const { windows, configure } = followers();
    windows.declare(atScreen);
    windows.geometry(session, content);
    windows.observed(measured(30));
    windows.readScreen(screen, "a take");
    const seq = lastAsk(configure);
    windows.observed(printed(seq, footer));
    // An older read's report crosses the newer one on its way to the host.
    windows.observed(printed(seq - 1, []));
    expect(windows.printed(screen)).toEqual({ via: "poll", top: 27, rows: 2 });
    expect(configure).toHaveBeenLastCalledWith(session, {
      ...inset,
      row: 27,
      width: 90,
      height: 2,
    });
  });

  test("a read of another terminal changes nothing at this one", () => {
    const { windows, configure } = followers();
    windows.declare(atScreen);
    const heard = windows.readScreen(screen, "a take");
    const seq = lastAsk(configure);
    windows.observed(
      printed(seq, footer, { pid: 30, tty: "/dev/ttys3" }),
    );
    expect(heard()).toBe(false);
    expect(windows.printed(screen)).toBeNull();
  });
});
