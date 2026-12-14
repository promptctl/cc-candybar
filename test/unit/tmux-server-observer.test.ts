import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import { productionTmuxServerObserver } from "../../src/daemon/tmux-server-observer";
import { handTimers } from "../helpers/hand-timers";

const FORMAT = "B #{pid}\t#{S:#{session_id}}";
const SUBSCRIBE = `'refresh-client' '-B' 'ccb::${FORMAT}'\n`;
const EXPAND = `'display-message' '-p' '${FORMAT}'\n`;
const READ = "B 7\t$1\t$2";
const OK: LaunchResult = { ok: true, stdout: "", stderr: "", exitCode: 0 };

// One control client, as tmux speaks to it: each `say` is a line it prints,
// and `end` how it ended, once whatever that leads to has run.
function observed() {
  let opts!: ChannelOpts;
  const exit = Promise.withResolvers<LaunchResult>();
  const write = jest.fn(),
    end = jest.fn();
  const snapshots: string[] = [];
  const lost: string[] = [];
  const close = productionTmuxServerObserver({
    clock: handTimers().clock,
    launchChannel: (given) => {
      opts = given;
      return { pid: 41, write, end, ended: exit.promise };
    },
  }).observe("/tmp/tmux-1/default", FORMAT, {
    snapshot: (raw) => snapshots.push(raw),
    lost: (why) => lost.push(why),
  });
  const say = (...lines: string[]) =>
    opts.heard.stdout(lines.map((line) => line + "\n").join(""));
  return {
    opts,
    write,
    end,
    snapshots,
    lost,
    close,
    say,
    finish: async (result: LaunchResult) => {
      exit.resolve(result);
      await exit.promise;
    },
  };
}

test("one control client per server, which moves no size, takes no pane output and is no session's nested client, subscribes to the format", () => {
  const { opts, write } = observed();
  expect(opts.bin).toBe("tmux");
  expect(opts.args).toEqual([
    "-S",
    "/tmp/tmux-1/default",
    "-N",
    "-C",
    "attach-session",
    "-E",
    "-f",
    "ignore-size,no-output,no-detach-on-destroy",
  ]);
  expect(opts.envOverlay).toEqual({ TMUX: null });
  expect(write.mock.calls).toEqual([[SUBSCRIBE]]);
});

test("a changed subscription is the snapshot, from any session", () => {
  const { say, snapshots } = observed();
  say(`%subscription-changed ccb $2 - - - : ${READ}`);
  expect(snapshots).toEqual([READ]);
});

test("a focus move reads the server at once and has the subscription send at its next tick; another notification waits for the subscription", () => {
  const { say, write, snapshots } = observed();
  write.mockClear();
  say(
    "%window-renamed @1 bash",
    "%layout-change @1 c19a,80x24,0,0,1 *",
    "%output %1 x",
  );
  expect(write).not.toHaveBeenCalled();
  for (const focus of [
    "%session-window-changed $0 @3",
    "%window-pane-changed @3 %4",
    "%client-session-changed /dev/ttys003 $1 b",
  ]) {
    write.mockClear();
    say(focus);
    expect(write.mock.calls).toEqual([[EXPAND + SUBSCRIBE]]);
  }
  // Its reply is the snapshot; a command with no output answers nothing.
  say("%begin 1 2 1", "%end 1 2 1", "%begin 1 3 1", READ, "%end 1 3 1");
  expect(snapshots).toEqual([READ]);
});

test("a refused read loses the server with tmux's words", () => {
  const { say, lost } = observed();
  say("%begin 1 3 1", "parse error: unknown command: x", "%error 1 3 1");
  expect(lost).toEqual(["parse error: unknown command: x"]);
});

test.each([
  [
    "what tmux said",
    "no server running on /tmp/tmux-1/default\n",
    [],
    "no server running on /tmp/tmux-1/default",
  ],
  // Detached, or its server exited, after it read the server.
  [
    "that it ended",
    "",
    [`%subscription-changed ccb $2 - - - : ${READ}`, "%exit"],
    "tmux control client ended",
  ],
])(
  "the client's end loses the server with %s",
  async (_, stderr, stdout, why) => {
    const { opts, say, finish, lost } = observed();
    opts.heard.stderr(stderr);
    say(...stdout);
    await finish(OK);
    expect(lost).toEqual([why]);
  },
);

test("a launch that fails loses the server with the launcher's reason", async () => {
  const { finish, lost } = observed();
  await finish({
    ok: false,
    reason: "spawn-error",
    error: "spawn tmux ENOENT",
    stdout: "",
    stderr: "",
    exitCode: null,
    signal: null,
  });
  expect(lost).toEqual([expect.stringContaining("ENOENT")]);
});

test("closing the observation ends the client, which reports nothing more", async () => {
  const { close, end, say, finish, snapshots, lost } = observed();
  close();
  expect(end).toHaveBeenCalledTimes(1);
  say(
    `%subscription-changed ccb $2 - - - : ${READ}`,
    "%begin 1 3 1",
    "%error 1 3 1",
    "%exit",
  );
  await finish(OK);
  expect(snapshots).toEqual([]);
  expect(lost).toEqual([]);
});
