import {
  autorun,
  compareStructural,
  observable,
  reaction,
  runInAction,
} from "mobx";
import { parseBarWindowArgv } from "../../src/bar-window/args";
import { SOURCE_PANE_CLOSED } from "../../src/bar-window/exit";
import type { TmuxServerView } from "../../src/daemon/pane-visibility";
import { WindowFollowers } from "../../src/daemon/window-followers";
import { StripSplits } from "../../src/daemon/strip-splits";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import { heldClock } from "../helpers/held-clock";

const OK: LaunchResult = { ok: true, stdout: "", stderr: "", exitCode: 0 };

// Followers that never run: each channel ends when the test says so. The
// host's losses and views stand in for its observer of each server.
function followers() {
  const clock = heldClock(new Date(0));
  const losses = observable.map<string, string>();
  const views = new Map<string, TmuxServerView>();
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
  const strips = new StripSplits(log);
  const windows = new WindowFollowers(
    { launchChannel },
    { node: ["node"], bundle: "/test/dist/index.mjs", socket: "/host/socket" },
    clock,
    log,
    true,
    {
      loss: (socket) => losses.get(socket),
      view: (socket) => views.get(socket) ?? null,
    }, configure,
    strips,
  );
  return { clock, channels, windows, losses, views, log, configure, strips };
}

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
  expect(JSON.parse(first.write.mock.calls[0]![0])).toEqual({kind:"contentHeight", ...source, rows:12});
  first.opts.heard.stdout('{"kind":"issue","reason":"Needs Accessibility"}\n');
  expect(windows.issue(a)).toBe("Needs Accessibility");
  windows.geometry(a, {...source,kind:"panelState",state:"ready",reason:""});
  expect(windows.visible.has(a)).toBe(true);
  expect(windows.visible.has(b)).toBe(false);
  windows.clickIssue(a, "Opening the link failed");
  expect(windows.issue(a)).toBe("Opening the link failed");
  windows.clickIssue(a, "");
  expect(windows.issue(a)).toBe("Needs Accessibility");
  windows.geometry(a, {...source,kind:"panelState",state:"hidden",reason:"off screen"});
  expect(windows.visible.has(a)).toBe(false);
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
  runInAction(() => losses.set("/tmp/one", "server exited"));
  const lost = "The host cannot observe this tmux server: server exited";
  said("");
  runInAction(() => losses.set("/tmp/other", "server exited"));
  runInAction(() => losses.delete("/tmp/one"));
  said("Needs Accessibility");
  expect(seen).toEqual(["", lost, "", "Needs Accessibility"]);
  expect(log.mock.calls).toEqual([
    ["warn", `window sid="a" ${lost}`],
    ["info", `window sid="a" ready`],
    ["warn", `window sid="a" Needs Accessibility`],
  ]);
  stop();
});

test("the rows a window's strip shares with Claude's pane stand as its live follower last read them", async () => {
  const { channels, windows, clock, log, strips } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  const said = (follower: number, rows: unknown) =>
    channels[follower]!.opts.heard.stdout(
      JSON.stringify({ kind: "split", rows }) + "\n",
    );
  said(0, 30);
  expect(strips.of(a)).toBe(30);
  said(0, null);
  expect(strips.of(a)).toBeUndefined();
  said(0, 28);
  expect(log).toHaveBeenCalledWith(
    "info",
    `strip lane=window sid=${JSON.stringify(a)} splitRows=28`,
  );
  // A report no follower writes is the daemon's defect: logged, never shown
  // on the bar, and it moves nothing the follower reported.
  said(0, 0);
  expect(strips.of(a)).toBe(28);
  expect(windows.issue(a)).toBe("");
  expect(log).toHaveBeenCalledWith(
    "error",
    expect.stringContaining("unreadable follower line"),
  );
  // A reset leaves the strip standing in tmux until the follower reads again.
  windows.reset(a);
  expect(strips.of(a)).toBe(28);
  // The session moves to another pane. The follower stopping here says
  // nothing more, so what it said last stands for nothing.
  windows.declare(
    new Map([[a, { target: { kind: "pane", hint: { ...pane, pane: "%2" } } }]]),
  );
  expect(strips.of(a)).toBeUndefined();
  said(0, 30);
  expect(strips.of(a)).toBeUndefined();
  // The one that follows the session there reports its own strip.
  channels[0]!.finish();
  await clock.settle(0);
  said(1, 26);
  expect(strips.of(a)).toBe(26);
  // A follower that ends on its own takes its strip with it.
  channels[1]!.finish(CRASHED);
  await clock.settle(0);
  expect(strips.of(a)).toBeUndefined();
});

test("a follower's status line is read through its one parser, and one it cannot read goes to the daemon log", () => {
  const { channels, windows, log } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", server: 7, truecolor: null };
  windows.declare(new Map([[a, { target: { kind: "pane", hint: pane } }]]));
  channels[0]!.opts.heard.stdout('{"kind":"issue","reason":7}\n');
  expect(windows.issue(a)).toBe("");
  expect(log).toHaveBeenCalledWith(
    "error",
    `window sid=${JSON.stringify(a)} unreadable follower line: Error: Invalid window follower status`,
  );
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
        tile: { window: "@1", left: 0, top: 0, width: 80, height: 24 },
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
  channels.at(-1)!.finish(CRASHED);
  await clock.settle(4999);
  expect(channels).toHaveLength(7);
  await clock.settle(1);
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
