import { autorun } from "mobx";
import { PaneVisibility, readServer } from "../../src/daemon/pane-visibility";
import type {
  ObservationLoss,
  TmuxServerObserver,
} from "../../src/daemon/tmux-server-observer";
import { handTimers } from "../helpers/hand-timers";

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
const failed = (reason: string): ObservationLoss => ({ kind: "failed", reason });
const gone = (reason: string): ObservationLoss => ({ kind: "gone", reason });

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

test("the layout rows are kept whole and apart from the view", () => {
  const layout = [
    "L %1|$1|@1|0|0|80|23|0|1",
    "K /dev/ttys9|9|$1|@1|0|0|0|bottom|on",
  ];
  const read = readOf(snapshot(7, row, ...layout));
  expect(read.layout).toBe(layout.join("\n"));
  expect(read.view).toEqual(readServerView(snapshot(7, row)));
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
  }> = [];
  const changed = jest.fn();
  const moved = jest.fn();
  const log = jest.fn();
  const timers = handTimers();
  const visibility = new PaneVisibility(
    {
      observe(socket, _format, events) {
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
  const pane = (width: number) => `L %1|$1|@1|0|0|${width}|23|0|1`;
  // The first read of an observation is news: nothing was read before it.
  a!.events.snapshot(snapshot(7, row, pane(80)));
  expect(moved.mock.calls).toEqual([["/a"]]);
  // An option set or a title change wakes a read and moves nothing laid out.
  a!.events.snapshot(snapshot(7, row, pane(80)));
  expect(moved).toHaveBeenCalledTimes(1);
  a!.events.snapshot(snapshot(7, row, pane(90)));
  expect(moved).toHaveBeenCalledTimes(2);
  a!.events.snapshot(
    snapshot(7, row, pane(90), "K /dev/ttys9|9|$1|@1|0|4|0|bottom|on"),
  );
  expect(moved).toHaveBeenCalledTimes(3);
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
  const losses: Array<ObservationLoss | undefined> = [];
  const stop = autorun(() => losses.push(visibility.loss("/a")));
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
  expect(visibility.loss("/a")).toEqual(failed("server exited"));
  previous.events.snapshot(snapshot(7));
  expect(changed).toHaveBeenCalledTimes(2);
  registrations[1]!.events.snapshot(snapshot(17, row));
  expect(changed.mock.lastCall?.[1].serverPid).toBe(17);
  expect(visibility.loss("/a")).toBeUndefined();
  previous.events.lost(failed("old completion"));
  expect(changed).toHaveBeenCalledTimes(3);
  expect(previous.close).toHaveBeenCalledTimes(1);
  expect(losses).toEqual([undefined, failed("server exited"), undefined]);
  stop();
});

test("synchronous failure at registration retires the returned observer", () => {
  const close = jest.fn();
  const changed = jest.fn();
  const visibility = new PaneVisibility(
    {
      observe(_socket, _format, events) {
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
  expect(visibility.loss("/s")).toEqual({
    kind: "defect",
    reason: "incomplete tmux server snapshot",
  });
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
  registrations.at(-1)!.events.snapshot(snapshot(7, row));
  expect(visibility.loss("/a")).toBeUndefined();
  lose();
  expect(visibility.loss("/a")).toEqual(failed("tmux control client ended"));
  expect(timers.due()).toEqual([5000]);
  // A server nobody wants any more is not observed again.
  visibility.reconcile(new Set());
  expect(timers.due()).toEqual([]);
});

test("a loss wakes the followers once as it begins, a failed restart wakes none, and the first read after it wakes them once more", () => {
  const { visibility, registrations, moved, timers } = harness();
  visibility.reconcile(new Set(["/a"]));
  const layout = "L %1|$1|@1|0|0|80|23|0|1";
  registrations.at(-1)!.events.snapshot(snapshot(7, row, layout));
  moved.mockClear();
  registrations.at(-1)!.events.lost(failed("tmux control client ended"));
  expect(moved).toHaveBeenCalledTimes(1);
  timers.fire();
  registrations.at(-1)!.events.lost(failed("tmux control client ended"));
  timers.fire();
  expect(moved).toHaveBeenCalledTimes(1);
  // The layout matches the host's last read, but the followers read the
  // server at the loss's wake, which may have moved since, so it wakes them.
  registrations.at(-1)!.events.snapshot(snapshot(7, row, layout));
  expect(moved).toHaveBeenCalledTimes(2);
  expect(visibility.loss("/a")).toBeUndefined();
  registrations.at(-1)!.events.snapshot(snapshot(7, row, layout));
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
  ["is too old to read", (events) => events.snapshot(tooOld)],
  ["sent a read the host cannot parse", (events) => events.snapshot("B 7")],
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
    [
      "warn",
      'visibility socket="/a" lost=1 failed: tmux control client ended',
    ],
    [
      "warn",
      'visibility socket="/a" lost=2 failed: tmux control client ended',
    ],
  ]);
});
