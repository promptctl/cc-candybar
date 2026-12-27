import { printedRows } from "../../src/render/printed-statusline";
import { autorun, compareStructural, reaction } from "mobx";
import { PaneVisibility, readServer } from "../../src/daemon/pane-visibility";
import type {
  ObservationLoss,
  TmuxServerObserver,
} from "../../src/daemon/tmux-server-observer";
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

// A read of server `pid`: its rows, then the observer's own client, on a
// session no pane below is in.
const read = (pid: number, ...rows: string[]) =>
  [`B ${pid}`, ...rows, "C $99 no-output", `E ${pid}`].join("\t");
// A read in which a terminal views session $1.
const snapshot = (pid: number, ...rows: string[]) =>
  read(pid, "C $1 terminal", ...rows);
const row = "P %1 $1 1 0 1 1 45 /dev/ttys001";
// A read from a tmux whose formats cannot list clients (before 3.4): not even
// the observer's own client is in it.
const tooOld = ["B 7", row, "E 7"].join("\t");
const readOf = (raw: string) => {
  const read = readServer(raw);
  if (read.kind !== "read") throw new Error(read.reason);
  return read;
};
const readServerView = (raw: string) => readOf(raw).view;
const failed = (reason: string): ObservationLoss => ({
  kind: "failed",
  reason,
});
const gone = (reason: string): ObservationLoss => ({ kind: "gone", reason });
// What every bar whose lane needs the server says of a loss.
const unobservable = (reason: string) =>
  `The host cannot observe this tmux server: ${reason}`;

test("the snapshot shows viewed current windows and every window a control client views, respecting zoom", () => {
  const shown = (...clients: string[]) =>
    [
      ...readServerView(
        read(
          7,
          "P %1 $1 1 0 1 1 41 /dev/tty1",
          "P %2 $1 1 0 0 1 42 /dev/tty2",
          "P %3 $1 0 0 1 1 43 /dev/tty3",
          "P %4 $2 1 0 1 1 44 /dev/tty4",
          "P %5 $3 1 1 1 1 45 /dev/tty5",
          "P %6 $3 1 1 0 1 46 /dev/tty6",
          ...clients,
        ),
      ).panes,
    ]
      .filter(([, pane]) => pane.shown)
      .map(([id]) => id);
  expect(shown("C $1 terminal", "C $3 terminal")).toEqual(["%1", "%2", "%5"]);
  expect(shown("C $1 control", "C $3 control")).toEqual([
    "%1",
    "%2",
    "%3",
    "%5",
  ]);
});

test("a client tmux sends no pane output views nothing, whichever reader it is", () => {
  const shown = (...clients: string[]) =>
    readServerView(read(7, row, ...clients)).panes.get("%1")?.shown;
  expect(shown()).toBe(false);
  expect(shown("C $1 no-output", "C $1 no-output")).toBe(false);
  expect(shown("C $1 no-output", "C $1 terminal")).toBe(true);
});

test("linked panes are shown in the union of sessions; mouse describes visible clients", () => {
  const linked = "P %1 $2 0 0 1 0 45 /dev/ttys001";
  const panes = (...rows: string[]) =>
    readServerView(snapshot(7, "C $2 terminal", ...rows)).panes.get("%1");
  expect(panes(row, linked)).toEqual({
    shown: true,
    zoomed: false,
    mouse: true,
    process: { pid: 45, tty: "/dev/ttys001" },
  });
  expect(panes(linked, row)).toEqual(panes(row, linked));
  expect(panes("C $2 control", linked, row)).toMatchObject({
    shown: true,
    mouse: false,
  });
});

test.each([
  ["an empty split", "P %2 $1 1 0 0 1 - -"],
  ["a pane kept after its process exited", "P %2 $1 1 0 0 1 - /dev/ttys002"],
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

test("the layout places each pane once however many sessions link its window", () => {
  const layout = [
    placed("%1", 0, 23),
    placed("%1", 0, 23, "$2"),
    WINDOW,
    WINDOW,
    "K /dev/ttys9|9|$1|@1|0|0|0|bottom|on|42",
  ];
  const read = readOf(snapshot(7, row, ...layout));
  expect(read.layout).toBe(layout.join("\n").replace("|42", ""));
  expect(read.view).toEqual(readServerView(snapshot(7, row)));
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
          run: null,
          windowLayout: { kind: "pane", pane: "%1" },
        },
      ],
    ]),
  );
  // A layout it cannot read says why, and leaves the panes' facts read.
  const unreadable = (...rows: string[]) => {
    const { view, geometry } = readOf(snapshot(7, row, ...rows));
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
        ), 0);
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
  registrations.at(-1)!.events.lost(failed("tmux ended"));
  expect(visibility.view("/a")).toBeNull();
  expect(heights.at(-1)).toEqual([24, 5]);
  // Only a server no longer observed takes its place with it.
  visibility.reconcile(new Set());
  expect(visibility.geometry("/a")).toBeNull();
  stop();
});

test.each([
  "B 7\tP %1 $2 1 0 1 0 45 /dev/ttys001",
  "B 7\tC $99 no-output\tE 8",
  snapshot(7, "P %1 $2 1 0"),
  snapshot(7, "C $2"),
  snapshot(7, "C $2 1"),
  snapshot(7, row, row.replace("45", "46")),
  // A pid with no tty is no state tmux reports.
  snapshot(7, "P %1 $1 1 0 1 1 45 -"),
  snapshot(7, "P %1 $1 1 0 1 1 -"),
])(
  "incomplete or conflicting metadata cannot declare a pane gone: the host's own defect",
  (raw) => {
    expect(readServer(raw)).toEqual({
      kind: "defect",
      reason: expect.any(String),
    });
  },
);

test("a read from a tmux that cannot list clients fails, naming the tmux candybar needs", () => {
  expect(readServer(tooOld)).toEqual(
    failed("tmux listed no clients: candybar needs tmux 3.4 or later"),
  );
});

type Events = Parameters<TmuxServerObserver["observe"]>[2];

function harness() {
  const registrations: Array<{
    socket: string;
    events: Events;
    close: jest.Mock;
    readEarly: jest.Mock;
  }> = [];
  const changed = jest.fn();
  const moved = jest.fn();
  const log = jest.fn();
  const timers = handTimers();
  const visibility = new PaneVisibility(
    {
      observe(socket, _format, events) {
        const close = jest.fn(),
          readEarly = jest.fn(() => 3);
        registrations.push({ socket, events, close, readEarly });
        return { close, readEarly };
      },
    },
    { changed, moved },
    log,
    timers.clock,
  );
  return { visibility, registrations, changed, moved, log, timers };
}

test("an early read reaches its server's open client alone, and each asking is logged with whether a client made it", () => {
  const { visibility, registrations, log } = harness();
  visibility.reconcile(new Set(["/a", "/b"]));
  const [a, b] = registrations;
  visibility.readEarly("/a", "pane=%1 rows=3 was=1");
  // A server the host does not observe has nothing to read.
  visibility.readEarly("/c", "pane=%2 rows=3 was=1");
  expect(a!.readEarly).toHaveBeenCalledTimes(1);
  expect(b!.readEarly).not.toHaveBeenCalled();
  a!.events.lost({ kind: "failed", reason: "the control client ended" });
  visibility.readEarly("/a", "pane=%1 rows=1 was=3");
  expect(a!.readEarly).toHaveBeenCalledTimes(1);
  visibility.reconcile(new Set());
  visibility.readEarly("/b", "pane=%3 rows=2 was=-");
  expect(b!.readEarly).not.toHaveBeenCalled();
  expect(
    log.mock.calls
      .map(([, line]) => String(line))
      .filter((line) => line.includes("early read")),
  ).toEqual([
    'visibility socket="/a" early read asked read=3 pane=%1 rows=3 was=1',
    'visibility socket="/c" early read unheard pane=%2 rows=3 was=1',
    'visibility socket="/a" early read unheard pane=%1 rows=1 was=3',
    'visibility socket="/b" early read unheard pane=%3 rows=2 was=-',
  ]);
});

test("a server is heard since a ticket once its observation publishes the read the ticket names, or a later observation publishes any read", () => {
  const { visibility, registrations, timers } = harness();
  visibility.reconcile(new Set(["/a"]));
  const [first] = registrations;
  const ticket = visibility.readEarly("/a", "pane=%1 rows=3 was=1");
  const heard: boolean[] = [];
  const stop = reaction(
    () => visibility.heardSince("/a", ticket),
    (now) => heard.push(now),
    { fireImmediately: true },
  );
  first!.events.snapshot(snapshot(7, row), 2);
  first!.events.snapshot(snapshot(7, row), 3);
  expect(heard).toEqual([false, true]);
  stop();
  // A lost server's client reads nothing, so only its next observation can
  // answer a ticket made now.
  first!.events.lost({ kind: "failed", reason: "the control client ended" });
  const unheard = visibility.readEarly("/a", "pane=%1 rows=1 was=3");
  first!.events.snapshot(snapshot(7, row), 9);
  expect(visibility.heardSince("/a", unheard)).toBe(false);
  timers.fire();
  registrations[1]!.events.snapshot(snapshot(7, row), 0);
  expect(visibility.heardSince("/a", unheard)).toBe(true);
  expect(visibility.heardSince("/b", ticket)).toBe(false);
});

test("an observer belongs to each interested socket until it loses its last consumer", () => {
  const { visibility, registrations, changed } = harness();
  expect(visibility.shown(null)).toBe(true);
  visibility.reconcile(new Set(["/a", "/b"]));
  const [a, b] = registrations;
  expect(visibility.shown(hint("/a", "%2"))).toBe(true);
  a!.events.snapshot(snapshot(7, row), 0);
  b!.events.snapshot(snapshot(8), 0);
  expect(visibility.shown(hint("/a", "%1"))).toBe(true);
  expect(visibility.shown(hint("/a", "%2"))).toBe(false);
  expect(visibility.shown(hint("/b", "%1"))).toBe(false);
  a!.events.snapshot(snapshot(7, row), 0);
  expect(changed).toHaveBeenCalledTimes(2);
  visibility.reconcile(new Set(["/a"]));
  expect(b!.close).toHaveBeenCalledTimes(1);
  b!.events.snapshot(snapshot(8, row), 0);
  expect(changed).toHaveBeenCalledTimes(3);
  expect(a!.close).not.toHaveBeenCalled();
  expect(visibility.shown(hint("/b", "%1"))).toBe(true);
  visibility.reconcile(new Set());
  expect(a!.close).toHaveBeenCalledTimes(1);
  // Dropping a server nobody wants is not losing it.
  expect(visibility.issue("/a")).toBe("");
});

test("a read that moves a pane and reaches a ticket is heard as one change", () => {
  const { visibility, registrations } = harness();
  visibility.reconcile(new Set(["/a"]));
  const [a] = registrations;
  const pane = (width: number) => `L %1|$1|@1|0|0|${width}|23|0|1|1|`;
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW), 0);
  const ticket = visibility.readEarly("/a", "pane=%1 rows=3 was=1");
  const seen: Array<{ width?: number; heard: boolean }> = [];
  const stop = reaction(
    () => ({
      width: visibility.geometry("/a")?.panes.get("%1")?.width,
      heard: visibility.heardSince("/a", ticket),
    }),
    (now) => seen.push(now),
    { fireImmediately: true, equals: compareStructural },
  );
  // The read the ticket names both moves the pane and is heard: a reader of
  // both never sees the new place with the read still unheard.
  a!.events.snapshot(snapshot(7, row, pane(90), WINDOW), 3);
  expect(seen).toEqual([
    { width: 80, heard: false },
    { width: 90, heard: true },
  ]);
  stop();
});

test("a follower is woken when its layout rows differ, not on every read", () => {
  const { visibility, registrations, moved } = harness();
  visibility.reconcile(new Set(["/a"]));
  const [a] = registrations;
  const pane = (width: number) => `L %1|$1|@1|0|0|${width}|23|0|1|1|`;
  // The first read of an observation is news: nothing was read before it.
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW), 0);
  expect(moved.mock.calls).toEqual([["/a"]]);
  // An option set or a title change wakes a read and moves nothing laid out.
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW), 0);
  expect(moved).toHaveBeenCalledTimes(1);
  a!.events.snapshot(snapshot(7, row, pane(90), WINDOW), 0);
  expect(moved).toHaveBeenCalledTimes(2);
  a!.events.snapshot(
    snapshot(
      7,
      row,
      pane(90),
      WINDOW,
      "K /dev/ttys9|9|$1|@1|0|4|0|bottom|on|42",
    ), 0);
  expect(moved).toHaveBeenCalledTimes(3);
  a!.events.snapshot(
    snapshot(
      7,
      row,
      pane(90),
      WINDOW,
      "K /dev/ttys9|9|$1|@1|0|4|0|bottom|on|43",
    ), 0);
  expect(moved).toHaveBeenCalledTimes(3);
  expect(visibility.panels("/a")).toMatchObject({
    kind: "ok",
    value: { clients: [{ activity: 43 }] },
  });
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
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW), 0);
  // Its mouse option turns off as its window widens.
  a!.events.snapshot(
    snapshot(7, row.replace(" 1 45 ", " 0 45 "), pane(90), WINDOW), 0);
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
  a!.events.snapshot(snapshot(7, row, pane(80), WINDOW), 0);
  // A newer tmux's layout, as the window widens twice.
  a!.events.snapshot(snapshot(7, row, pane(90), newer), 0);
  a!.events.snapshot(snapshot(7, row, pane(100), newer), 0);
  expect(visibility.view("/a")?.panes.has("%1")).toBe(true);
  expect([visibility.geometry("/a"), visibility.issue("/a")]).toEqual([
    null,
    "",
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
  a!.events.snapshot(snapshot(7, row, pane(100), WINDOW), 0);
  expect(visibility.geometry("/a")?.panes.get("%1")?.width).toBe(100);
});

test("a hint naming another server than the socket's is a pane that is not shown, whatever the id", () => {
  const { visibility, registrations } = harness();
  visibility.reconcile(new Set(["/a"]));
  registrations[0]!.events.snapshot(snapshot(7, row), 0);
  expect(visibility.shown(hint("/a", "%1"))).toBe(true);
  expect(visibility.shown(hint("/a", "%1", 6))).toBe(false);
});

test("loss publishes unknown, its retry reconnects; the old observer cannot publish", () => {
  const { visibility, registrations, changed, moved, timers } = harness();
  const wanted = new Set(["/a"]);
  visibility.reconcile(wanted);
  const previous = registrations[0]!;
  previous.events.snapshot(snapshot(7), 0);
  // A reader of the loss follows it as it changes.
  const issues: string[] = [];
  const stop = autorun(() => issues.push(visibility.issue("/a")));
  moved.mockClear();
  previous.events.lost(failed("server exited"));
  expect(previous.close).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenLastCalledWith("/a", null);
  // The followers there are woken: their server may be gone.
  expect(moved.mock.calls).toEqual([["/a"]]);
  expect(visibility.shown(hint("/a", "%1"))).toBe(true);
  visibility.reconcile(wanted);
  expect(registrations).toHaveLength(1);
  timers.fire();
  // Restarting the observation does not hide the loss; a read ends it.
  expect(visibility.issue("/a")).toBe(unobservable("server exited"));
  previous.events.snapshot(snapshot(7), 0);
  expect(changed).toHaveBeenCalledTimes(2);
  registrations[1]!.events.snapshot(snapshot(17, row), 0);
  expect(changed.mock.lastCall?.[1].serverPid).toBe(17);
  expect(visibility.issue("/a")).toBe("");
  previous.events.lost(failed("old completion"));
  expect(changed).toHaveBeenCalledTimes(3);
  expect(previous.close).toHaveBeenCalledTimes(1);
  expect(issues).toEqual(["", unobservable("server exited"), ""]);
  stop();
});

test("a server whose tmux cannot list clients cannot be observed, and says candybar needs tmux 3.4 or later", () => {
  const { visibility, registrations } = harness();
  visibility.reconcile(new Set(["/a"]));
  registrations[0]!.events.snapshot(tooOld, 0);
  expect(visibility.issue("/a")).toBe(
    unobservable("tmux listed no clients: candybar needs tmux 3.4 or later"),
  );
});

test("synchronous failure at registration retires the returned observer", () => {
  const close = jest.fn();
  const changed = jest.fn();
  const log = jest.fn();
  const visibility = new PaneVisibility(
    {
      observe(_socket, _format, events) {
        events.snapshot("B 7\n", 0);
        return { close, readEarly: jest.fn(() => 1) };
      },
    },
    { changed, moved: jest.fn() },
    log,
    handTimers().clock,
  );
  visibility.reconcile(new Set(["/s"]));
  expect(close).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith("/s", null);
  // The host's own defect is its log's, never a bar's.
  expect(log.mock.calls).toContainEqual([
    "warn",
    'visibility socket="/s" lost=1 defect: incomplete tmux server snapshot',
  ]);
  expect(visibility.issue("/s")).toBe("");
});

test("a lost server is observed again on its own, later each time it stays lost, and promptly again once read", () => {
  const { visibility, registrations, timers } = harness();
  visibility.reconcile(new Set(["/a"]));
  const lose = () =>
    registrations.at(-1)!.events.lost(failed("tmux control client ended"));
  const delays: number[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    lose();
    delays.push(...timers.due());
    timers.fire();
  }
  expect(delays).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  expect(registrations).toHaveLength(7);
  registrations.at(-1)!.events.snapshot(snapshot(7, row), 0);
  expect(visibility.issue("/a")).toBe("");
  lose();
  expect(visibility.issue("/a")).toBe(unobservable("tmux control client ended"));
  expect(timers.due()).toEqual([5000]);
  // A server nobody wants any more is not observed again.
  visibility.reconcile(new Set());
  expect(timers.due()).toEqual([]);
});

test("a loss wakes the followers once as it begins, a failed restart wakes none, and the first read after it wakes them once more", () => {
  const { visibility, registrations, moved, timers } = harness();
  visibility.reconcile(new Set(["/a"]));
  const layout = [placed("%1", 0, 23), WINDOW];
  registrations.at(-1)!.events.snapshot(snapshot(7, row, ...layout), 0);
  moved.mockClear();
  registrations.at(-1)!.events.lost(failed("tmux control client ended"));
  expect(moved).toHaveBeenCalledTimes(1);
  timers.fire();
  registrations.at(-1)!.events.lost(failed("tmux control client ended"));
  timers.fire();
  expect(moved).toHaveBeenCalledTimes(1);
  // The layout matches the host's last read, but the followers read the
  // server at the loss's wake, which may have moved since, so it wakes them.
  registrations.at(-1)!.events.snapshot(snapshot(7, row, ...layout), 0);
  expect(moved).toHaveBeenCalledTimes(2);
  expect(visibility.issue("/a")).toBe("");
  registrations.at(-1)!.events.snapshot(snapshot(7, row, ...layout), 0);
  expect(moved).toHaveBeenCalledTimes(2);
  registrations.at(-1)!.events.lost(failed("tmux control client ended"));
  expect(moved).toHaveBeenCalledTimes(3);
});

test("a request from a server lost as gone brings its backed-off retry forward to the first delay, and never puts one off", () => {
  const { visibility, registrations, timers } = harness();
  const wanted = new Set(["/a"]);
  visibility.reconcile(wanted);
  const lose = () =>
    registrations.at(-1)!.events.lost(gone("no server running on /a"));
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

test.each<[string, (events: Events) => void]>([
  ["refused the read", (events) => events.lost(failed("unknown flag -B"))],
  ["is too old to read", (events) => events.snapshot(tooOld, 0)],
  ["sent a read the host cannot parse", (events) => events.snapshot("B 7", 0)],
])("a request from a server that %s leaves its retry backed off", (_, ends) => {
  const { visibility, registrations, timers } = harness();
  const wanted = new Set(["/a"]);
  visibility.reconcile(wanted);
  const lose = () => ends(registrations.at(-1)!.events);
  lose();
  timers.fire();
  lose();
  timers.fire();
  lose();
  expect(timers.due()).toEqual([20_000]);
  visibility.reconcile(wanted, "/a");
  expect(timers.due()).toEqual([20_000]);
});

test("every loss is logged with how many came in a row", () => {
  const { visibility, registrations, timers, log } = harness();
  visibility.reconcile(new Set(["/a"]));
  const lose = () =>
    registrations.at(-1)!.events.lost(failed("tmux control client ended"));
  lose();
  timers.fire();
  lose();
  expect(log.mock.calls).toEqual([
    ["warn", 'visibility socket="/a" lost=1 failed: tmux control client ended'],
    ["warn", 'visibility socket="/a" lost=2 failed: tmux control client ended'],
  ]);
});

test("the last marked row belongs only to its live pane outside copy mode", () => {
  const bottom = (mode: number, server: number) => {
    const result = readServer(
      snapshot(
        7,
        row,
        "W @1|b25d,80x24,0,0,1|",
        "L %1|$1|@1|0|0|80|24|0|1|1|",
        `R %1 ${mode}`,
      ),
      { server, pane: "%1", run: { bottom: 15, count: 2 } },
    );
    if (result.kind !== "read" || result.geometry.kind !== "ok")
      throw new Error("expected a tiled pane");
    return result.geometry.value.panes.get("%1")!.run?.bottom ?? null;
  };
  expect(bottom(0, 7)).toBe(15);
  expect(bottom(1, 7)).toBeNull();
  expect(bottom(0, 8)).toBeNull();
});

test("a new take can change the height inside an unchanged run of marks", () => {
  const { visibility, registrations, moved } = harness();
  visibility.reconcile(new Set(["/a"]));
  const raw = snapshot(7, row, "W @1|b25d,80x24,0,0,1|",
    "L %1|$1|@1|0|0|80|24|0|1|1|", "R %1 0");
  const read = (through: number) => registrations[0]!.events.snapshot(
    raw, through, { server: 7, pane: "%1", run: { bottom: 22, count: 4 } },
  );
  let height = 2;
  const placed: unknown[] = [];
  moved.mockImplementation(() => {
    const marks = visibility.geometry("/a")!.panes.get("%1")!.run;
    placed.push(printedRows(marks, height));
  });
  read(1);
  height = 4;
  registrations[0]!.readEarly.mockReturnValueOnce(2).mockReturnValueOnce(3);
  visibility.readEarly("/a", "pane %1 height changed");
  // Read 2 has been sent. A background pane asks before its reply arrives.
  visibility.readEarly("/a", "pane %2 height changed");
  read(2);
  expect(placed.at(-1)).toEqual({ top: 19, rows: 4 });
  read(3);
  read(4);
  expect(placed).toEqual([{ top: 21, rows: 2 }, { top: 19, rows: 4 }]);
});
