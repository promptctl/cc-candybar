import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import { spawnErrored } from "../../src/proc/launch";
import {
  productionTmuxServerObserver,
  type ObservationLoss,
} from "../../src/daemon/tmux-server-observer";
import { handTimers } from "../helpers/hand-timers";

const FORMAT = "B #{pid}\t#{S:#{session_id}}";
const SUBSCRIBE = `'refresh-client' '-B' 'ccb::${FORMAT}'\n`;
const EXPAND = `'display-message' '-p' '${FORMAT}'\n`;
const READ = "B 7\t$1\t$2";
const OK: LaunchResult = { ok: true, stdout: "", stderr: "", exitCode: 0 };
const REFUSED: LaunchResult = {
  ok: false,
  reason: "non-zero",
  stdout: "",
  stderr: "",
  exitCode: 1,
  signal: null,
};

// One control client, as tmux speaks to it: each `say` is a line it prints,
// and `end` how it ended, once whatever that leads to has run.
function observed() {
  let opts!: ChannelOpts;
  const exit = Promise.withResolvers<LaunchResult>();
  const write = jest.fn(),
    end = jest.fn();
  const snapshots: string[] = [];
  const lost: ObservationLoss[] = [];
  const logged: string[] = [];
  const timers = handTimers();
  const { close, readEarly } = productionTmuxServerObserver(
    {
      clock: timers.clock,
      launchChannel: (given) => {
        opts = given;
        return { pid: 41, write, end, ended: exit.promise };
      },
    },
    (_level, line) => {
      logged.push(line);
    },
  ).observe("/tmp/tmux-1/default", FORMAT, {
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
    logged,
    close,
    readEarly,
    timers,
    say,
    finish: async (result: LaunchResult) => {
      exit.resolve(result);
      await exit.promise;
    },
  };
}

test("early reads asked for while one waits are that one read, and a closed observation makes none", () => {
  const { write, timers, readEarly, close, logged } = observed();
  const socket = JSON.stringify("/tmp/tmux-1/default");
  readEarly();
  readEarly();
  expect(timers.due()).toEqual([50]);
  expect(write.mock.calls).toEqual([[SUBSCRIBE]]);
  timers.fire();
  // The read adds the subscription again, as a focus read does.
  expect(write.mock.calls).toEqual([[SUBSCRIBE], [EXPAND + SUBSCRIBE]]);
  // [LAW:nothing-unseen] The one read is logged where its timer makes it.
  expect(logged).toEqual([`visibility socket=${socket} early read ran`]);
  readEarly();
  expect(timers.due()).toEqual([50]);
  close();
  expect(timers.due()).toEqual([]);
  // [LAW:nothing-unseen] A read dropped with its observation says so.
  expect(logged.at(-1)).toBe(
    `visibility socket=${socket} early read dropped with its observation`,
  );
  readEarly();
  expect(timers.due()).toEqual([]);
  expect(write).toHaveBeenCalledTimes(2);
});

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
    "ignore-size,no-output,no-detach-on-destroy,new-layouts",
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

test("a refused read fails the observation with tmux's words", () => {
  const { say, lost } = observed();
  say("%begin 1 3 1", "parse error: unknown command: x", "%error 1 3 1");
  expect(lost).toEqual([
    { kind: "failed", reason: "parse error: unknown command: x" },
  ]);
});

test.each<[string, string, string[], LaunchResult, ObservationLoss]>([
  [
    "is gone when tmux refused it, saying no server runs at its socket",
    "no server running on /tmp/tmux-1/default\n",
    [],
    REFUSED,
    { kind: "gone", reason: "no server running on /tmp/tmux-1/default" },
  ],
  [
    "fails with tmux's words when they say anything else",
    "sessions should be nested with care, unset $TMUX to force\n",
    [],
    REFUSED,
    {
      kind: "failed",
      reason: "sessions should be nested with care, unset $TMUX to force",
    },
  ],
  // Detached, or its server exited, after it read the server.
  [
    "fails when it ended saying nothing",
    "",
    [`%subscription-changed ccb $2 - - - : ${READ}`, "%exit"],
    OK,
    { kind: "failed", reason: "tmux control client ended" },
  ],
])("the client's end %s", async (_, stderr, stdout, exit, loss) => {
  const { opts, say, finish, lost } = observed();
  opts.heard.stderr(stderr);
  say(...stdout);
  await finish(exit);
  expect(lost).toEqual([loss]);
});

test("a launch that fails fails the observation with the launcher's reason", async () => {
  const { finish, lost } = observed();
  const launched = spawnErrored({ kind: "not-found", program: "tmux" });
  await finish(launched);
  expect(lost).toEqual([
    { kind: "failed", reason: expect.stringContaining(launched.error) },
  ]);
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
