import {
  autorun,
  compareStructural,
  observable,
  reaction,
  runInAction,
} from "mobx";
import { SOURCE_PANE_CLOSED } from "../src/bar-window/exit";
import type { TmuxServerView } from "../src/daemon/pane-visibility";
import { WindowFollowers } from "../src/daemon/window-followers";
import { sessionIdOf } from "../src/daemon/foundations/session-id";
import type { ChannelOpts, LaunchResult } from "../src/proc/launcher";
import { heldClock } from "./helpers/held-clock";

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
  const windows = new WindowFollowers(
    { launchChannel },
    { node: ["node"], bundle: "/test/dist/index.mjs", socket: "/host/socket" },
    clock,
    log,
    true,
    {
      loss: (socket) => losses.get(socket),
      view: (socket) => views.get(socket) ?? null,
    },
  );
  return { clock, channels, windows, losses, views, log };
}

test("placement changes reuse a follower and a new session waits for the pane's prior owner to exit", async () => {
  const { clock, channels, windows } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b");
  const pane = { socket: "/tmp/tmux", pane: "%73", truecolor: null };
  windows.declare(new Map([[a, { pane, placement: "docked" }]]));
  const first = channels[0]!;
  windows.declare(new Map([[a, { pane, placement: "inset" }]]));
  expect(channels).toHaveLength(1);
  expect(JSON.parse(first.write.mock.calls[0]![0])).toEqual({
    kind: "placement",
    value: "inset",
  });
  first.opts.heard.stdout('{"kind":"issue","reason":"Needs Accessibility"}\n');
  expect(windows.issue(a)).toBe("Needs Accessibility");
  windows.declare(new Map([[b, { pane, placement: "inset" }]]));
  expect(first.end).toHaveBeenCalledTimes(1);
  expect(channels).toHaveLength(1);
  expect(windows.issue(a)).toBeUndefined();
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
  windows.declare(new Map([[b, { pane, placement: "inset" }]]));
  await clock.settle(6000);
  expect(channels).toHaveLength(2);
  expect(windows.issue(b)).toBe("Claude's tmux pane closed");
  windows.declare(
    new Map([[b, { pane: { ...pane, pane: "%74" }, placement: "inset" }]]),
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
  const one = { socket: "/tmp/one", pane: "%1", truecolor: null };
  const two = { socket: "/tmp/two", pane: "%2", truecolor: null };
  windows.declare(
    new Map([
      [a, { pane: one, placement: "inset" }],
      [b, { pane: two, placement: "inset" }],
      [c, { pane: undefined, placement: "inset" }],
    ]),
  );
  expect([...windows.sockets()]).toEqual(["/tmp/one", "/tmp/two"]);
  expect(windows.issue(c)).toBe(
    "The window surface requires an attached local tmux client.",
  );
  for (const { write } of channels) write.mockClear();
  windows.tmuxMoved("/tmp/one");
  const [first, second] = channels;
  expect(first!.opts.args).toContain("/tmp/one");
  expect(first!.write.mock.calls).toEqual([['{"kind":"tmux"}\n']]);
  expect(second!.write).not.toHaveBeenCalled();
  windows.declare(new Map());
  expect([...windows.sockets()]).toEqual([]);
  expect(windows.issue(c)).toBeUndefined();
});

test("a lost observer of the session's server shows while the host holds the loss, whatever the follower says", () => {
  const { channels, windows, losses, log } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", truecolor: null };
  windows.declare(new Map([[a, { pane, placement: "inset" }]]));
  const said = (reason: string) =>
    channels[0]!.opts.heard.stdout(
      JSON.stringify({ kind: "issue", reason }) + "\n",
    );
  // What draws the bar reads the issue and follows it.
  const seen: Array<string | undefined> = [];
  const stop = autorun(() => seen.push(windows.issue(a)));
  runInAction(() => losses.set("/tmp/one", "server exited"));
  const lost = "The host cannot observe this tmux server: server exited";
  said("");
  runInAction(() => losses.set("/tmp/other", "server exited"));
  runInAction(() => losses.delete("/tmp/one"));
  said("Needs Accessibility");
  expect(seen).toEqual([undefined, lost, undefined, "Needs Accessibility"]);
  expect(log.mock.calls).toEqual([
    ["warn", `window sid="a" ${lost}`],
    ["info", `window sid="a" ready`],
    ["warn", `window sid="a" Needs Accessibility`],
  ]);
  stop();
});

test("a follower's status line is read through its one parser", () => {
  const { channels, windows } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", truecolor: null };
  windows.declare(new Map([[a, { pane, placement: "inset" }]]));
  channels[0]!.opts.heard.stdout('{"kind":"issue","reason":7}\n');
  expect(windows.issue(a)).toBe("Error: Invalid window follower status");
});

test("the servers followers lay out on are observable, so the host observes them whatever changed a demand", () => {
  const { windows } = followers();
  const a = sessionIdOf("a");
  const one = { socket: "/tmp/one", pane: "%1", truecolor: null };
  const seen: string[][] = [];
  const stop = reaction(
    () => windows.sockets(),
    (sockets) => seen.push([...sockets]),
    { equals: compareStructural },
  );
  windows.declare(new Map([[a, { pane: one, placement: "inset" }]]));
  windows.declare(new Map([[a, { pane: one, placement: "docked" }]]));
  windows.declare(
    new Map([
      [a, { pane: { ...one, socket: "/tmp/two" }, placement: "docked" }],
    ]),
  );
  expect(seen).toEqual([["/tmp/one"], ["/tmp/two"]]);
  stop();
});

test("a demand for one session re-derives no other session's issue", () => {
  const { windows } = followers();
  const a = sessionIdOf("a"),
    b = sessionIdOf("b");
  const one = { socket: "/tmp/one", pane: "%1", truecolor: null };
  const two = { socket: "/tmp/two", pane: "%2", truecolor: null };
  let derived = 0;
  const stop = autorun(() => {
    windows.issue(a);
    derived++;
  });
  windows.declare(new Map([[a, { pane: one, placement: "inset" }]]));
  expect(derived).toBe(2);
  windows.declare(
    new Map([
      [a, { pane: one, placement: "inset" }],
      [b, { pane: two, placement: "inset" }],
    ]),
  );
  windows.declare(
    new Map([
      [a, { pane: one, placement: "inset" }],
      [b, { pane: two, placement: "docked" }],
    ]),
  );
  expect(derived).toBe(2);
  stop();
});

test("a follower's report that Claude's pane closed parks its session unless the host still reads that pane on the server it was followed on", async () => {
  const { clock, channels, windows, views } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", truecolor: null };
  const closed: LaunchResult = {
    ok: false,
    reason: "non-zero",
    exitCode: SOURCE_PANE_CLOSED,
    stdout: "",
    stderr: "",
    signal: null,
  };
  const server = (serverPid: number, id: string): TmuxServerView => ({
    serverPid,
    panes: new Map([
      [id, { shown: true, zoomed: false, mouse: false, process: null }],
    ]),
  });
  const view = (next: TmuxServerView | null) => {
    if (next) views.set("/tmp/one", next);
    else views.delete("/tmp/one");
    windows.viewed("/tmp/one");
  };
  const end = async (n: number) => {
    channels[n]!.finish(closed);
    await clock.settle(0);
  };
  // A follower started before the host read its pane is bound to the first
  // server the host reads it on.
  windows.declare(new Map([[a, { pane, placement: "inset" }]]));
  view(server(7, "%1"));
  // The host still reads the pane on that server: the report restarts.
  await end(0);
  expect(windows.issue(a)).toBe("Claude's tmux pane closed");
  await clock.settle(5000);
  expect(channels).toHaveLength(2);
  // The host no longer reads it: the session waits, through any delay.
  view(null);
  await end(1);
  await clock.settle(60_000);
  expect(channels).toHaveLength(2);
  // A new server at the socket numbers its panes afresh, so its %1 is not
  // Claude's: Claude died with the old server.
  view(server(8, "%1"));
  expect(channels).toHaveLength(2);
  // Unless the session speaks from that pane: resumed on the new server.
  windows.heardFrom(a);
  expect(channels).toHaveLength(3);
  // Heard before the host reads the pane: it follows once the host does.
  view(null);
  await end(2);
  windows.heardFrom(a);
  expect(channels).toHaveLength(3);
  view(server(9, "%1"));
  expect(channels).toHaveLength(4);
  view(server(9, "%1"));
  view(null);
  await end(3);
  // The server it was followed on, heard again after its socket came back.
  view(server(9, "%2"));
  expect(channels).toHaveLength(4);
  view(server(9, "%1"));
  expect(channels).toHaveLength(5);
  // A new server read while a follower runs does not rebind it: the report
  // that its pane closed parks, though the new server has a %1.
  view(server(10, "%1"));
  await end(4);
  await clock.settle(5000);
  expect(channels).toHaveLength(5);
  await windows.close();
});
