import {
  autorun,
  compareStructural,
  observable,
  reaction,
  runInAction,
} from "mobx";
import { parseBarWindowArgv } from "../../src/bar-window/args";
import { SOURCE_PANE_CLOSED } from "../../src/bar-window/exit";
import type {
  ServerGeometry,
  TmuxServerView,
} from "../../src/daemon/pane-visibility";
import type { ObservationLoss } from "../../src/daemon/tmux-server-observer";
import { WindowFollowers } from "../../src/daemon/window-followers";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import { heldClock } from "../helpers/held-clock";
import { TmuxWindow, pane as tiled, serverOf } from "../helpers/tmux-window";

const OK: LaunchResult = { ok: true, stdout: "", stderr: "", exitCode: 0 };

// Followers that never run: each channel ends when the test says so. The
// host's losses and views stand in for its observer of each server.
function followers() {
  const clock = heldClock(new Date(0));
  const losses = observable.map<string, ObservationLoss>({}, { deep: false });
  const views = new Map<string, TmuxServerView>();
  const geometries = new Map<string, ServerGeometry>();
  const log = jest.fn();
  const channels: Array<{
    opts: ChannelOpts;
    write: jest.Mock;
    end: jest.Mock;
    finish: (exit?: LaunchResult) => void;
  }> = [];
  const launchChannel = (opts: ChannelOpts) => {
    let finish!: (exit?: LaunchResult) => void;
    const ended = new Promise<LaunchResult>((resolve) => {
      finish = (exit) => resolve(exit ?? OK);
    });
    const write = jest.fn(),
      end = jest.fn();
    channels.push({ opts, write, end, finish });
    return { pid: 10, write, end, ended };
  };
  const configure = jest.fn();
  const readEarly = jest.fn();
  const windows = new WindowFollowers(
    { launchChannel },
    { node: ["node"], bundle: "/test/dist/index.mjs", socket: "/host/socket" },
    clock,
    log,
    true,
    {
      loss: (socket) => losses.get(socket),
      geometry: (socket) => geometries.get(socket) ?? null,
      view: (socket) => views.get(socket) ?? null,
      readEarly,
    }, configure,
  );
  return {
    clock,
    channels,
    windows,
    losses,
    views,
    geometries,
    log,
    configure,
    readEarly,
  };
}

test("a session's panel asks for its rows before it shows, and no longer once it is reset, refused or gone", async () => {
  const { windows, clock, channels } = followers();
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
  // A new attachment has measured nothing.
  windows.reset(a);
  expect(windows.rows(a)).toBe(0);
  asks(3);
  expect(windows.rows(a)).toBe(3);
  windows.declare(
    new Map([[a, { target: { kind: "refused", reason: "No pane" } }]]),
  );
  expect(windows.rows(a)).toBe(0);
  // Declared again, its last height reserves no rows until its panel measures.
  windows.declare(new Map([[a, follow]]));
  expect(windows.rows(a)).toBe(0);
  windows.declare(new Map());
  expect(windows.rows(a)).toBe(0);
  // Declared again, it starts from no measurement.
  windows.declare(new Map([[a, follow]]));
  expect(windows.rows(a)).toBe(0);
  // With no demand left, the retiring follower's exit starts no other.
  windows.declare(new Map());
  for (const channel of channels) channel.finish();
  await clock.settle(0);
  await windows.close();
});

test("an answer Claude took, of another height than its last in a followed pane, reads that pane's server early once", async () => {
  const { windows, clock, channels, readEarly } = followers();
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
  channels[0]!.finish();
  await clock.settle(0);
  // The follower that replaces it has heard of no answer there.
  windows.declare(new Map([[a, follow]]));
  windows.statuslineTaken(pane, 14);
  expect(readEarly.mock.calls[2]).toEqual([
    pane.socket,
    'sid="a" pane=%7 rows=14 was=-',
  ]);
  windows.declare(new Map());
  for (const channel of channels) channel.finish();
  await clock.settle(0);
  await windows.close();
});

test("the rows the host reads printed in a followed pane are logged once for each change of them, and the follower is told of every read", () => {
  const { channels, windows, geometries, log } = followers();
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
  expect(log.mock.calls).toEqual([
    // The follower's first line reads its pane before any move there.
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
    ["info", 'window sid="a" pane=%1 printed rows=1 top=39 via=poll'],
    ["info", 'window sid="a" pane=%1 printed rows=14 top=26 via=poll'],
    ["info", 'window sid="a" pane=%1 printed none sample=-'],
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
  ]);
  // The follower lays out from every read, changed or not.
  expect(
    channels[0]!.write.mock.calls.map(([line]) => JSON.parse(line)),
  ).toEqual([
    { kind: "tmux", footer: "40:0:40" },
    { kind: "tmux", footer: "40:0:40" },
    { kind: "tmux", footer: "27:0:40" },
    { kind: "tmux", footer: "-" },
    { kind: "tmux" },
  ]);
});

// The server as the host reads it, with `sample` where tmux looks for the marks in
// every pane.
function footerOf(window: TmuxWindow, sample: string): ServerGeometry {
  const server = serverOf(window);
  return {
    ...server,
    panes: new Map(
      [...server.panes].map(([id, place]) => [id, { ...place, footer: sample }]),
    ),
  };
}

test("a follower logs the rows its pane prints as it starts, before any move there", () => {
  const { channels, windows, geometries, log } = followers();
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
  expect(log.mock.calls).toEqual([
    ["info", 'window sid="a" pane=%1 printed rows=14 top=26 via=poll'],
  ]);
  // The follower lays out from the same read it logs.
  expect(
    channels[0]!.write.mock.calls.map(([line]) => JSON.parse(line)),
  ).toEqual([{ kind: "tmux", footer: "27:0:40" }]);
});

test("geometry changes reuse a follower and a new session waits for the pane's prior owner to exit", async () => {
  const { clock, channels, windows } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b");
  const pane = { socket: "/tmp/tmux", pane: "%73", server: 7, truecolor: null };
  windows.declare(
    new Map([[a, { target: { kind: "pane", hint: pane } }]]),
  );
  const first = channels[0]!;
  // The follower is told the server its session's hint names, beside the pane.
  expect(parseBarWindowArgv(first.opts.args!.slice(-4))).toEqual({
    session: a,
    target: { socket: pane.socket, server: pane.server, pane: pane.pane },
  });
  windows.declare(
    new Map([[a, { target: { kind: "pane", hint: pane } }]]),
  );
  expect(channels).toHaveLength(1);
  const source = {session:a, generation:"gen", attachment:"a-1"};
  windows.geometry(a, {kind:"contentHeight", ...source, rows:12});
  expect(windows.rows(a)).toBe(12);
  expect(windows.rows(b)).toBe(0);
  expect(JSON.parse(first.write.mock.calls[0]![0])).toEqual({kind:"contentHeight", ...source, rows:12});
  first.opts.heard.stdout('{"kind":"issue","reason":"Needs Accessibility"}\n');
  expect(windows.issue(a)).toBe("Needs Accessibility");
  windows.geometry(a, {...source,kind:"panelState",state:"ready",reason:""});
  expect(windows.visible(a)).toBe(true);
  expect(windows.visible(b)).toBe(false);
  windows.clickIssue(a, "Opening the link failed");
  expect(windows.issue(a)).toBe("Opening the link failed");
  windows.clickIssue(a, "");
  expect(windows.issue(a)).toBe("Needs Accessibility");
  windows.geometry(a, {...source,kind:"panelState",state:"hidden",reason:"off screen"});
  expect(windows.visible(a)).toBe(false);
  expect(windows.rows(a)).toBe(0);
  // A returning page need not repeat an unchanged height. On a later
  // return it can also close the menu before acknowledging readiness.
  windows.geometry(a, {...source,kind:"panelState",state:"ready",reason:""});
  expect(windows.rows(a)).toBe(12);
  windows.geometry(a, {...source,kind:"panelState",state:"unavailable",reason:"missing grid"});
  expect(windows.rows(a)).toBe(0);
  windows.geometry(a, {...source,kind:"contentHeight",rows:1});
  expect(windows.rows(a)).toBe(0);
  windows.geometry(a, {...source,kind:"panelState",state:"ready",reason:""});
  expect(windows.rows(a)).toBe(1);
  // A blank line on stderr says nothing, so the reason it gave stands.
  first.opts.heard.stderr("\n");
  expect(windows.issue(a)).toBe("Needs Accessibility");
  // Following again, it has no issue left to say.
  first.opts.heard.stdout(FOLLOWING);
  expect(windows.issue(a)).toBe("");
  first.opts.heard.stdout('{"kind":"issue","reason":"Needs Accessibility"}\n');
  windows.declare(
    new Map([[b, { target: { kind: "pane", hint: pane } }]]),
  );
  expect(windows.rows(a)).toBe(0);
  expect(windows.rows(b)).toBe(0);
  expect(first.end).toHaveBeenCalledTimes(1);
  expect(channels).toHaveLength(1);
  expect(windows.issue(a)).toBe("");
  first.finish();
  await clock.settle(0);
  expect(channels).toHaveLength(2);
  expect(channels[1]!.opts.args).toContain(b);
  channels[1]!.finish({
    ok: false,
    reason: "non-zero",
    exitCode: SOURCE_PANE_CLOSED,
    stdout: "",
    stderr: "",
    signal: null,
  });
  await clock.settle(0);
  windows.declare(
    new Map([[b, { target: { kind: "pane", hint: pane } }]]),
  );
  await clock.settle(6000);
  expect(channels).toHaveLength(2);
  expect(windows.issue(b)).toBe("Claude's tmux pane closed");
  windows.declare(
    new Map([
      [
        b,
        {
          target: { kind: "pane", hint: { ...pane, pane: "%74" } },
        },
      ],
    ]),
  );
  expect(channels).toHaveLength(3);
  const closed = windows.close();
  expect(channels[2]!.end).toHaveBeenCalledTimes(1);
  channels[2]!.finish();
  await closed;
});

test("a followed session's server is observed by the host, and a layout change there reaches only that server's followers", () => {
  const { channels, windows } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b"),
    c = sessionIdOf("c");
  const one = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  const two = { socket: "/tmp/two", pane: "%2", server: 7, truecolor: null };
  windows.declare(
    new Map([
      [a, { target: { kind: "pane", hint: one } }],
      [b, { target: { kind: "pane", hint: two } }],
      [c, { target: { kind: "refused", reason: "not in tmux" } }],
    ]),
  );
  expect([...windows.sockets()]).toEqual(["/tmp/one", "/tmp/two"]);
  expect(windows.issue(c)).toBe("not in tmux");
  for (const { write } of channels) write.mockClear();
  windows.tmuxMoved("/tmp/one");
  const [first, second] = channels;
  expect(first!.opts.args).toContain("/tmp/one");
  expect(first!.write.mock.calls).toEqual([['{"kind":"tmux"}\n']]);
  expect(second!.write).not.toHaveBeenCalled();
  windows.declare(new Map());
  expect([...windows.sockets()]).toEqual([]);
  expect(windows.issue(c)).toBe("");
});

test("a lost observer of the session's server shows while the host holds the loss, whatever the follower says", () => {
  const { channels, windows, losses, log } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  const said = (reason: string) =>
    channels[0]!.opts.heard.stdout(
      JSON.stringify({ kind: "issue", reason }) + "\n",
    );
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
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
    ["warn", `window sid="a" ${lost}`],
    ["info", `window sid="a" ready`],
    ["warn", `window sid="a" Needs Accessibility`],
  ]);
  stop();
});

test("the host's defect in reading the session's server stays off the bar, whose issue is the follower's", () => {
  const { channels, windows, losses, log } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  channels[0]!.opts.heard.stdout(
    JSON.stringify({ kind: "issue", reason: "Needs Accessibility" }) + "\n",
  );
  runInAction(() =>
    losses.set("/tmp/one", {
      kind: "defect",
      reason: "unrecognized tmux snapshot row",
    }),
  );
  expect(windows.issue(a)).toBe("Needs Accessibility");
  expect(log.mock.calls).toEqual([
    ["info", 'window sid="a" pane=%1 printed none sample=unread'],
    ["warn", `window sid="a" Needs Accessibility`],
  ]);
});

test("a follower's status line is read through its one parser", () => {
  const { channels, windows } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  channels[0]!.opts.heard.stdout('{"kind":"issue","reason":7}\n');
  expect(windows.issue(a)).toBe("Error: Invalid window follower status");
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

const CLOSED: LaunchResult = {
  ok: false,
  reason: "non-zero",
  exitCode: SOURCE_PANE_CLOSED,
  stdout: "",
  stderr: "",
  signal: null,
};
const CRASHED: LaunchResult = { ...CLOSED, exitCode: 1 };
const FOLLOWING = '{"kind":"following"}\n';
const read = (panes: Record<string, number | null>): TmuxServerView => ({
  serverPid: 7,
  panes: new Map(
    Object.entries(panes).map(([id, pid]) => [
      id,
      {
        shown: true,
        zoomed: false,
        mouse: false,
        process: pid === null ? null : { pid, tty: "/dev/ttys001" },
      },
    ]),
  ),
});

test("a follower's report that Claude's pane closed parks its session until the session speaks from that pane while the host reads a process in it", async () => {
  const { clock, channels, windows, views } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  channels[0]!.opts.heard.stdout(FOLLOWING);
  channels[0]!.finish(CLOSED);
  await clock.settle(0);
  expect(windows.issue(a)).toBe("Claude's tmux pane closed");
  // However long it waits, a server at the socket, which can be a new one
  // reusing the pane id, lifts nothing on its own.
  views.set(pane.socket, read({ "%1": 40 }));
  await clock.settle(60_000);
  expect(channels).toHaveLength(1);
  // Word naming another pane, or from another session, is not this one's.
  windows.heardFrom(a, { ...pane, pane: "%2" });
  windows.heardFrom(a, { ...pane, socket: "/tmp/two" });
  windows.heardFrom(sessionIdOf("b"), pane);
  // Word while the host reads no process in the pane starts nothing that
  // could only find it empty.
  views.set(pane.socket, read({ "%1": null }));
  windows.heardFrom(a, pane);
  views.delete(pane.socket);
  windows.heardFrom(a, pane);
  await clock.settle(60_000);
  expect(channels).toHaveLength(1);
  // The session's word lifts the park through the restart wait, which
  // further word neither shortens nor repeats.
  views.set(pane.socket, read({ "%1": 40 }));
  windows.heardFrom(a, pane);
  windows.heardFrom(a, pane);
  await clock.settle(4999);
  expect(channels).toHaveLength(1);
  await clock.settle(1);
  expect(channels).toHaveLength(2);
  // A follower that never found the pane makes the next wait longer.
  channels[1]!.finish(CLOSED);
  await clock.settle(0);
  windows.heardFrom(a, pane);
  await clock.settle(9999);
  expect(channels).toHaveLength(2);
  await clock.settle(1);
  expect(channels).toHaveLength(3);
  const ended = windows.close();
  channels[2]!.finish();
  await ended;
});

test("a session's followers that keep ending without finding Claude's pane start again later each time, and promptly once one finds it", async () => {
  const { clock, channels, windows } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  const waits: number[] = [];
  for (let i = 0; i < 6; i++) {
    channels.at(-1)!.finish(CRASHED);
    await clock.settle(0);
    const before = channels.length;
    // Bounded past the longest wait, so a follower that never starts fails.
    let waited = 0;
    while (channels.length === before && waited <= 60_000) {
      await clock.settle(1000);
      waited += 1000;
    }
    waits.push(waited);
  }
  expect(waits).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  // A follower that found the pane resets the wait, whatever ended it.
  channels.at(-1)!.opts.heard.stdout(FOLLOWING);
  const source = {session:a, generation:"gen", attachment:"a-1"};
  windows.geometry(a, {kind:"contentHeight", ...source, rows:12});
  windows.geometry(a, {kind:"panelState", ...source, state:"ready", reason:""});
  expect(windows.rows(a)).toBe(12);
  channels.at(-1)!.finish(CRASHED);
  await clock.settle(4999);
  expect(channels).toHaveLength(7);
  expect(windows.rows(a)).toBe(0);
  await clock.settle(1);
  expect(windows.rows(a)).toBe(12);
  expect(channels).toHaveLength(8);
  // A demand on another pane starts at once, owing nothing to the old one.
  const moved = { ...pane, pane: "%2" };
  channels.at(-1)!.finish(CRASHED);
  await clock.settle(0);
  windows.declare(new Map([[a, { target: { kind: "pane", hint: moved } }]]));
  expect(channels).toHaveLength(9);
  expect(channels.at(-1)!.opts.args).toContain("%2");
  const ended = windows.close();
  channels.at(-1)!.finish();
  await ended;
});

test("a follower that closed for a reason of its own, a replaced server, reports that reason and not only that its pane closed", async () => {
  const { clock, channels, windows } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(
    new Map([[a, { target: { kind: "pane", hint: pane } }]]),
  );
  channels[0]!.opts.heard.stdout(
    '{"kind":"issue","reason":"tmux list-panes failed (tmux server was replaced)"}\n',
  );
  channels[0]!.finish(CLOSED);
  await clock.settle(0);
  expect(windows.issue(a)).toBe(
    "tmux list-panes failed (tmux server was replaced)",
  );
});
