import { autorun } from "mobx";
import { PaneVisibility, readServer } from "../../src/daemon/pane-visibility";
import type { TmuxServerObserver } from "../../src/daemon/tmux-server-observer";
import { handTimers } from "../helpers/hand-timers";
import { TmuxWindow, pane } from "../helpers/tmux-window";

// The pid each socket's snapshot below names.
const SERVER: Readonly<Record<string, number>> = { "/a": 7, "/b": 8 };
const hint = (socket: string, pane: string, server = SERVER[socket]!) => ({
  socket,
  pane,
  server,
  truecolor: null,
});

const snapshot = (pid: number, ...rows: string[]) =>
  [`B ${pid}`, ...rows, `E ${pid}`].join("\n");
const row = "P %1 $1 1 1 0 1 1 45 /dev/ttys001";
const readServerView = (raw: string) => readServer(raw).view;

test("the snapshot shows attached current windows and every control-mode window, respecting zoom", () => {
  const panes = (...clients: string[]) =>
    readServerView(
      snapshot(
        7,
        "P %1 $1 1 1 0 1 1 41 /dev/tty1",
        "P %2 $1 1 1 0 0 1 42 /dev/tty2",
        "P %3 $1 1 0 0 1 1 43 /dev/tty3",
        "P %4 $2 0 1 0 1 1 44 /dev/tty4",
        "P %5 $3 2 1 1 1 1 45 /dev/tty5",
        "P %6 $3 2 1 1 0 1 46 /dev/tty6",
        ...clients,
      ),
    ).panes;
  const shown = (...clients: string[]) =>
    [...panes(...clients)].filter(([, pane]) => pane.shown).map(([id]) => id);
  expect(shown("C $1 0")).toEqual(["%1", "%2", "%5"]);
  expect(shown("C $1 1", "C $3 1")).toEqual(["%1", "%2", "%3", "%5"]);
});

test("linked panes are shown in the union of sessions; mouse describes visible clients", () => {
  const linked = "P %1 $2 1 0 0 1 0 45 /dev/ttys001";
  const panes = (...rows: string[]) =>
    readServerView(snapshot(7, ...rows)).panes.get("%1");
  expect(panes(row, linked)).toEqual({
    shown: true,
    zoomed: false,
    mouse: true,
    process: { pid: 45, tty: "/dev/ttys001" },
  });
  expect(panes(linked, row)).toEqual(panes(row, linked));
  expect(panes("C $2 1", linked, row)).toMatchObject({
    shown: true,
    mouse: false,
  });
});

test.each([
  ["an empty split", "P %2 $1 1 1 0 0 1 - -"],
  ["a pane kept after its process exited", "P %2 $1 1 1 0 0 1 - /dev/ttys002"],
])("%s runs no process and is still a pane", (_, pane) => {
  const view = readServerView(snapshot(7, row, pane));
  expect(view.panes.get("%2")).toEqual({
    shown: true,
    zoomed: false,
    mouse: true,
    process: null,
  });
  expect(view.panes.get("%1")?.shown).toBe(true);
});

// A `PANE_LAYOUT` row: pane %1 of window @1, `rows` tall.
const placed = (pane: string, top: number, rows: number, session = "$1") =>
  `L ${pane}|${session}|@1|0|${top}|80|${rows}|0|1|1|`;
// A `WINDOW_LAYOUT` row: window @1 holding pane %1 alone, as it is listed for
// each session it is linked into.
const WINDOW = "W @1|b25d,80x23,0,0,1";

test("the layout rows are kept whole, and place each pane once however many sessions link its window", () => {
  const layout = [
    placed("%1", 0, 23),
    placed("%1", 0, 23, "$2"),
    WINDOW,
    WINDOW,
    "K /dev/ttys9|9|$1|@1|0|0|0|bottom|on",
  ];
  const read = readServer(snapshot(7, row, ...layout, "C $1 0"));
  expect(read.layout).toBe(layout.join("\n"));
  expect(read.view).toEqual(readServer(snapshot(7, row, "C $1 0")).view);
  expect(read.geometry.kind === "ok" && read.geometry.value.panes).toEqual(
    new Map([
      [
        "%1",
        {
          pane: "%1",
          window: "@1",
          left: 0,
          top: 0,
          width: 80,
          height: 23,
          zoomed: false,
          active: true,
          running: true,
          floating: null,
          windowLayout: { kind: "pane", pane: "%1" },
        },
      ],
    ]),
  );
  // A layout it cannot read says why, and leaves the panes' facts read.
  const unreadable = (...rows: string[]) => {
    const { view, geometry } = readServer(snapshot(7, row, ...rows));
    expect(view).toEqual(read.view);
    return geometry;
  };
  expect([
    unreadable("L %1|$1|@1|0|0|80|23|0|1"),
    unreadable(placed("%1", 0, 23)),
    unreadable(placed("%1", 0, 23), 'W @1|{"V":3,"L":{}}'),
  ]).toEqual(
    [
      "tmux returned an incomplete pane layout row",
      "tmux listed a pane in a window it gave no layout for",
      "tmux returned an unknown window layout version",
    ].map((reason) => ({ kind: "failed", reason })),
  );
});

test("a pane that only moves is published to what reads its place and to nothing that reads visibility, and a loss leaves its place standing", () => {
  const { visibility, registrations, changed, log } = harness();
  visibility.reconcile(new Set(["/a"]));
  const window = new TmuxWindow(pane("%1", 30));
  window.split("%1", "%2", 2);
  const read = () =>
    registrations
      .at(-1)!
      .events.snapshot(
        snapshot(
          7,
          row,
          ...["%1", "%2"].map((p) => "L " + window.layoutRow(p)),
          "W " + window.windowRow(),
        ),
      );
  const heights: number[][] = [];
  const stop = autorun(() =>
    heights.push(
      [...(visibility.geometry("/a")?.panes.values() ?? [])].map(
        (pane) => pane.height,
      ),
    ),
  );
  read();
  read();
  window.resize("%1", 24);
  read();
  expect(heights).toEqual([[], [27, 2], [24, 5]]);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledTimes(1);
  registrations.at(-1)!.events.lost("guardian died");
  expect(visibility.view("/a")).toBeNull();
  expect(heights.at(-1)).toEqual([24, 5]);
  // Only a server no longer observed takes its place with it.
  visibility.reconcile(new Set());
  expect(visibility.geometry("/a")).toBeNull();
  stop();
});

test.each([
  "B 7\nP %1 $2 0 1 0 1 0 45 /dev/ttys001",
  "B 7\nE 8",
  snapshot(7, "P %1 $2 0 1 0"),
  snapshot(7, "C $2"),
  snapshot(7, row, row.replace("45", "46")),
  // A pid with no tty is no state tmux reports.
  snapshot(7, "P %1 $1 1 1 0 1 1 45 -"),
  snapshot(7, "P %1 $1 1 1 0 1 1 -"),
])("incomplete or conflicting metadata cannot declare a pane gone", (raw) => {
  expect(() => readServerView(raw)).toThrow();
});

function harness() {
  type Events = Parameters<TmuxServerObserver["observe"]>[1];
  const registrations: Array<{
    socket: string;
    events: Events;
    close: jest.Mock;
  }> = [];
  const changed = jest.fn();
  const moved = jest.fn();
  const log = jest.fn();
  const timers = handTimers();
  const visibility = new PaneVisibility(
    {
      observe(socket, events) {
        const close = jest.fn();
        registrations.push({ socket, events, close });
        return close;
      },
    },
    { changed, moved },
    log,
    timers.clock,
  );
  return { visibility, registrations, changed, moved, log, timers };
}

test("an observer belongs to each interested socket until it loses its last consumer", () => {
  const { visibility, registrations, changed } = harness();
  expect(visibility.shown(null)).toBe(true);
  visibility.reconcile(new Set(["/a", "/b"]));
  const [a, b] = registrations;
  expect(visibility.shown(hint("/a", "%2"))).toBe(true);
  a!.events.snapshot(snapshot(7, row));
  b!.events.snapshot(snapshot(8));
  expect(visibility.shown(hint("/a", "%1"))).toBe(true);
  expect(visibility.shown(hint("/a", "%2"))).toBe(false);
  expect(visibility.shown(hint("/b", "%1"))).toBe(false);
  a!.events.snapshot(snapshot(7, row));
  expect(changed).toHaveBeenCalledTimes(2);
  visibility.reconcile(new Set(["/a"]));
  expect(b!.close).toHaveBeenCalledTimes(1);
  b!.events.snapshot(snapshot(8, row));
  expect(changed).toHaveBeenCalledTimes(3);
  expect(a!.close).not.toHaveBeenCalled();
  expect(visibility.shown(hint("/b", "%1"))).toBe(true);
  visibility.reconcile(new Set());
  expect(a!.close).toHaveBeenCalledTimes(1);
  // Dropping a server nobody wants is not losing it.
  expect(visibility.loss("/a")).toBeUndefined();
});

test("a follower is woken when its layout rows differ, not on every read", () => {
  const { visibility, registrations, moved } = harness();
  visibility.reconcile(new Set(["/a"]));
  const [a] = registrations;
  const pane = (width: number) => `L %1|$1|@1|0|0|${width}|23|0|1|1|`;
  // The first read of an observation is news: nothing was read before it.
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW));
  expect(moved.mock.calls).toEqual([["/a"]]);
  // An option set or a title change wakes a read and moves nothing laid out.
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW));
  expect(moved).toHaveBeenCalledTimes(1);
  a!.events.snapshot(snapshot(7, row, pane(90), WINDOW));
  expect(moved).toHaveBeenCalledTimes(2);
  a!.events.snapshot(
    snapshot(7, row, pane(90), WINDOW, "K /dev/ttys9|9|$1|@1|0|4|0|bottom|on"),
  );
  expect(moved).toHaveBeenCalledTimes(3);
});

test("a read that changes a pane's facts and its place is heard with the place it read", () => {
  const { visibility, registrations, changed, moved } = harness();
  visibility.reconcile(new Set(["/a"]));
  const [a] = registrations;
  const pane = (width: number) => `L %1|$1|@1|0|0|${width}|23|0|1|1|`;
  const width = () => visibility.geometry("/a")?.panes.get("%1")?.width;
  const heard: Array<[string, number | undefined]> = [];
  changed.mockImplementation(() => heard.push(["changed", width()]));
  moved.mockImplementation(() => heard.push(["moved", width()]));
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW));
  // Its mouse option turns off as its window widens.
  a!.events.snapshot(
    snapshot(7, row.replace(" 1 45 ", " 0 45 "), pane(90), WINDOW),
  );
  expect(heard).toEqual([
    ["changed", 80],
    ["moved", 80],
    ["changed", 90],
    ["moved", 90],
  ]);
});

test("a layout the host cannot read leaves the server heard and its panes' place unknown, said once", () => {
  const { visibility, registrations, changed, moved, log } = harness();
  visibility.reconcile(new Set(["/a"]));
  const [a] = registrations;
  const pane = (width: number) => `L %1|$1|@1|0|0|${width}|23|0|1|1|`;
  const newer = 'W @1|{"V":3,"L":{}}';
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW));
  // A newer tmux's layout, as the window widens twice.
  a!.events.snapshot(snapshot(7, row, pane(90), newer));
  a!.events.snapshot(snapshot(7, row, pane(100), newer));
  expect(visibility.view("/a")?.panes.has("%1")).toBe(true);
  expect([visibility.geometry("/a"), visibility.loss("/a")]).toEqual([
    null,
    undefined,
  ]);
  expect([changed, moved].map((heard) => heard.mock.calls.length)).toEqual([
    1, 3,
  ]);
  expect(
    log.mock.calls.filter(([, line]) => String(line).startsWith("geometry")),
  ).toEqual([
    [
      "warn",
      'geometry socket="/a" unknown: tmux returned an unknown window layout version',
    ],
  ]);
  a!.events.snapshot(snapshot(7, row, pane(100), WINDOW));
  expect(visibility.geometry("/a")?.panes.get("%1")?.width).toBe(100);
});

test("a hint naming another server than the socket's is a pane that is not shown, whatever the id", () => {
  const { visibility, registrations } = harness();
  visibility.reconcile(new Set(["/a"]));
  registrations[0]!.events.snapshot(snapshot(7, row));
  expect(visibility.shown(hint("/a", "%1"))).toBe(true);
  expect(visibility.shown(hint("/a", "%1", 6))).toBe(false);
});

test("loss publishes unknown, its retry reconnects; the old observer cannot publish", () => {
  const { visibility, registrations, changed, moved, timers } = harness();
  const wanted = new Set(["/a"]);
  visibility.reconcile(wanted);
  const previous = registrations[0]!;
  previous.events.snapshot(snapshot(7));
  // A reader of the loss follows it as it changes.
  const losses: Array<string | undefined> = [];
  const stop = autorun(() => losses.push(visibility.loss("/a")));
  moved.mockClear();
  previous.events.lost("server exited");
  expect(previous.close).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenLastCalledWith("/a", null);
  // The followers there are woken: their server may be gone.
  expect(moved.mock.calls).toEqual([["/a"]]);
  expect(visibility.shown(hint("/a", "%1"))).toBe(true);
  visibility.reconcile(wanted);
  expect(registrations).toHaveLength(1);
  timers.fire();
  // Restarting the observation does not hide the loss; a read ends it.
  expect(visibility.loss("/a")).toBe("server exited");
  previous.events.snapshot(snapshot(7));
  expect(changed).toHaveBeenCalledTimes(2);
  registrations[1]!.events.snapshot(snapshot(17, row));
  expect(changed.mock.lastCall?.[1].serverPid).toBe(17);
  expect(visibility.loss("/a")).toBeUndefined();
  previous.events.lost("old completion");
  expect(changed).toHaveBeenCalledTimes(3);
  expect(previous.close).toHaveBeenCalledTimes(1);
  expect(losses).toEqual([undefined, "server exited", undefined]);
  stop();
});

test("synchronous failure at registration retires the returned observer", () => {
  const close = jest.fn();
  const changed = jest.fn();
  const visibility = new PaneVisibility(
    {
      observe(_socket, events) {
        events.snapshot("B 7\n");
        return close;
      },
    },
    { changed, moved: jest.fn() },
    jest.fn(),
    handTimers().clock,
  );
  visibility.reconcile(new Set(["/s"]));
  expect(close).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith("/s", null);
  expect(visibility.loss("/s")).toBe("incomplete tmux server snapshot");
});

test("a lost server is observed again on its own, later each time it stays lost, and promptly again once read", () => {
  const { visibility, registrations, timers } = harness();
  visibility.reconcile(new Set(["/a"]));
  const lose = () => registrations.at(-1)!.events.lost("guardian died");
  const delays: number[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    lose();
    delays.push(...timers.due());
    timers.fire();
  }
  expect(delays).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  expect(registrations).toHaveLength(7);
  registrations.at(-1)!.events.snapshot(snapshot(7, row));
  expect(visibility.loss("/a")).toBeUndefined();
  lose();
  expect(visibility.loss("/a")).toBe("guardian died");
  expect(timers.due()).toEqual([5000]);
  // A server nobody wants any more is not observed again.
  visibility.reconcile(new Set());
  expect(timers.due()).toEqual([]);
});

test("a loss wakes the followers once as it begins, a failed restart wakes none, and the first read after it wakes them once more", () => {
  const { visibility, registrations, moved, timers } = harness();
  visibility.reconcile(new Set(["/a"]));
  const layout = [placed("%1", 0, 23), WINDOW];
  registrations.at(-1)!.events.snapshot(snapshot(7, row, ...layout));
  moved.mockClear();
  registrations.at(-1)!.events.lost("guardian died");
  expect(moved).toHaveBeenCalledTimes(1);
  timers.fire();
  registrations.at(-1)!.events.lost("guardian died");
  timers.fire();
  expect(moved).toHaveBeenCalledTimes(1);
  // The layout matches the host's last read, but the followers read the
  // server at the loss's wake, which may have moved since, so it wakes them.
  registrations.at(-1)!.events.snapshot(snapshot(7, row, ...layout));
  expect(moved).toHaveBeenCalledTimes(2);
  expect(visibility.loss("/a")).toBeUndefined();
  registrations.at(-1)!.events.snapshot(snapshot(7, row, ...layout));
  expect(moved).toHaveBeenCalledTimes(2);
  registrations.at(-1)!.events.lost("guardian died");
  expect(moved).toHaveBeenCalledTimes(3);
});

test("a request from a lost server brings its backed-off retry forward to the first delay, and never puts one off", () => {
  const { visibility, registrations, timers } = harness();
  const wanted = new Set(["/a"]);
  visibility.reconcile(wanted);
  const lose = () => registrations.at(-1)!.events.lost("guardian died");
  lose();
  timers.fire();
  lose();
  timers.fire();
  lose();
  expect(timers.due()).toEqual([20_000]);
  visibility.reconcile(wanted, "/a");
  expect(timers.due()).toEqual([5000]);
  expect(registrations).toHaveLength(3);
  // Requests at any rate start it once a delay at most.
  for (let second = 0; second < 5; second++) {
    visibility.reconcile(wanted, "/a");
    timers.pass(1000);
  }
  expect(registrations).toHaveLength(4);
  // A failure after a request waits the first delay, as requests keep coming.
  lose();
  expect(timers.due()).toEqual([5000]);
  // A request from another server moves nothing here.
  timers.fire();
  lose();
  expect(timers.due()).toEqual([10_000]);
  visibility.reconcile(wanted, "/b");
  expect(timers.due()).toEqual([10_000]);
});
