import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { until } from "../scripts/lib/until";
import { SOURCE_PANE_CLOSED } from "../src/bar-window/exit";
import { WindowFollowers } from "../src/daemon/window-followers";
import { sessionIdOf } from "../src/daemon/foundations/session-id";
import type {
  ChannelOpts,
  LaunchOpts,
  LaunchResult,
} from "../src/proc/launcher";
import { heldClock } from "./helpers/held-clock";
import { WORLD } from "./helpers/host";
import { tmuxServer } from "./helpers/private-tmux";

const OK: LaunchResult = { ok: true, stdout: "", stderr: "", exitCode: 0 };
const KILLED: LaunchResult = {
  ok: false,
  reason: "signal",
  signal: "SIGKILL",
  exitCode: null,
  stdout: "",
  stderr: "",
};

// Followers that never run: each channel ends when the test says so.
function followers(
  launch: (spec: LaunchOpts) => Promise<LaunchResult> = async () => OK,
) {
  const clock = heldClock(new Date(0));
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
    { launchChannel, launch },
    { node: ["node"], bundle: "/test/dist/index.mjs", socket: "/host/socket" },
    clock,
    jest.fn(),
    true,
  );
  return { clock, channels, windows };
}
const reservationOf = (opts: ChannelOpts) => opts.args!.at(-1)!;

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
  // No follower's reservation is named like another's.
  expect(reservationOf(channels[1]!.opts)).not.toBe(reservationOf(first.opts));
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

test("a followed session's server is observed by the host, and each read reaches only that server's followers", () => {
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
  windows.tmuxRead("/tmp/one");
  const [first, second] = channels;
  expect(first!.opts.args).toContain("/tmp/one");
  expect(first!.write.mock.calls).toEqual([['{"kind":"tmux"}\n']]);
  expect(second!.write).not.toHaveBeenCalled();
  windows.declare(new Map());
  expect([...windows.sockets()]).toEqual([]);
  expect(windows.issue(c)).toBeUndefined();
});

test("a lost observer of the session's server shows until that server is read again, whatever the follower says", () => {
  const { channels, windows } = followers();
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", truecolor: null };
  windows.declare(new Map([[a, { pane, placement: "inset" }]]));
  const said = (reason: string) =>
    channels[0]!.opts.heard.stdout(
      JSON.stringify({ kind: "issue", reason }) + "\n",
    );
  windows.tmuxLost("/tmp/one", "server exited");
  const lost = "The host cannot observe this tmux server: server exited";
  expect(windows.issue(a)).toBe(lost);
  said("");
  expect(windows.issue(a)).toBe(lost);
  windows.tmuxRead("/tmp/other");
  expect(windows.issue(a)).toBe(lost);
  windows.tmuxRead("/tmp/one");
  expect(windows.issue(a)).toBeUndefined();
});

test("a reservation the host could not remove shows until a later read of its server removes it", async () => {
  let refuse = true;
  const tmux: string[][] = [];
  const { clock, channels, windows } = followers(async (spec) => {
    tmux.push(spec.args ?? []);
    return refuse
      ? {
          ok: false,
          reason: "non-zero",
          exitCode: 1,
          stdout: "",
          stderr: "server busy",
          signal: null,
        }
      : OK;
  });
  const a = sessionIdOf("a");
  const pane = { socket: "/tmp/one", pane: "%1", truecolor: null };
  windows.declare(new Map([[a, { pane, placement: "inset" }]]));
  const reservation = reservationOf(channels[0]!.opts);
  channels[0]!.finish(KILLED);
  await clock.settle(0);
  expect(tmux.at(-1)).toEqual(
    expect.arrayContaining(["-S", "/tmp/one", "list-panes"]),
  );
  expect(tmux.at(-1)!.join(" ")).toContain(reservation);
  expect(windows.issue(a)).toMatch(
    /^Could not remove the window's reserved rows: tmux list-panes failed/,
  );
  // The follower's restart does not clear it; only the removal does.
  await clock.settle(6000);
  expect(channels).toHaveLength(2);
  channels[1]!.opts.heard.stdout('{"kind":"issue","reason":""}\n');
  expect(windows.issue(a)).toMatch(/^Could not remove/);
  refuse = false;
  windows.tmuxRead("/tmp/one");
  await clock.settle(0);
  expect(windows.issue(a)).toBeUndefined();
  const closed = windows.close();
  channels[1]!.finish();
  await closed;
});

// [LAW:behavior-not-structure] Only a real tmux server shows the rows gone.
test("the host removes a killed follower's reserved rows and no one else's", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ccb-followers-"));
  const server = tmuxServer(dir, { cols: 80, rows: 24 });
  try {
    const { channels, windows } = followers((spec) =>
      WORLD.launcher.launch(spec),
    );
    const a = sessionIdOf("a");
    windows.declare(
      new Map([
        [
          a,
          {
            pane: { socket: server.socket, pane: server.pane, truecolor: null },
            placement: "inset",
          },
        ],
      ]),
    );
    const split = (title: string) =>
      server
        .run(
          "split-window",
          "-d",
          "-l",
          "1",
          "-t",
          server.pane,
          "-T",
          title,
          "-P",
          "-F",
          "#{pane_id}",
          "",
        )
        .trim();
    const reserved = split(reservationOf(channels[0]!.opts));
    const other = split("cc-candybar-window-someone-else");
    const panes = () =>
      server.run("list-panes", "-a", "-F", "#{pane_id}").trim().split("\n");
    expect(panes()).toEqual(
      expect.arrayContaining([server.pane, reserved, other]),
    );
    channels[0]!.finish(KILLED);
    await until(
      () => !panes().includes(reserved),
      "the killed follower's reservation removed",
    );
    expect(panes()).toEqual(expect.arrayContaining([server.pane, other]));
    expect(windows.issue(a)).toBe("killed by SIGKILL");
    await windows.close();
  } finally {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
