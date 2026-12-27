import { markedRows, printedRows } from "../../src/render/printed-statusline";
import { ROW_MARK } from "../../src/render/row-marks";
import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import { spawnErrored } from "../../src/proc/launch";
import {
  productionTmuxServerObserver,
  type ObservationLoss,
  type PaneMarks,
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
  const footers: (PaneMarks | undefined)[] = [];
  const throughs: number[] = [];
  const lost: ObservationLoss[] = [];
  const logged: string[] = [];
  const timers = handTimers();
  const observer = productionTmuxServerObserver(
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
  );
  const { close, readEarly } = observer.observe("/tmp/tmux-1/default", FORMAT, {
    snapshot: (raw, through, footer) => {
      footers.push(footer);
      snapshots.push(raw);
      throughs.push(through);
    },
    lost: (why) => lost.push(why),
  });
  const say = (...lines: string[]) =>
    opts.heard.stdout(lines.map((line) => line + "\n").join(""));
  return {
    observer,
    opts,
    write,
    end,
    snapshots,
    throughs,
    footers,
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
    "-t",
    ":",
    "-f",
    "ignore-size,no-output,no-detach-on-destroy,new-layouts",
  ]);
  expect(opts.envOverlay).toEqual({ TMUX: null, TMUX_PANE: null });
  expect(write.mock.calls).toEqual([[SUBSCRIBE]]);
});

test("a changed subscription is the snapshot, from any session", () => {
  const { say, snapshots } = observed();
  say(`%subscription-changed ccb $2 - - - : ${READ}`);
  expect(snapshots).toEqual([READ]);
});

test("each snapshot says the last read answered, so one heard after a read's reply was expanded after the asking", () => {
  const { say, timers, readEarly, snapshots, throughs } = observed();
  // The subscription's own reply.
  say("%begin 1 1 1", "%end 1 1 1");
  expect(readEarly()).toBe(1);
  say(`%subscription-changed ccb $2 - - - : before`);
  timers.fire();
  // Sent, not yet answered: a tick now may predate tmux handling it.
  say(`%subscription-changed ccb $2 - - - : between`);
  say("%begin 1 2 1", READ, "%end 1 2 1", "%begin 1 3 1", "%end 1 3 1");
  say(`%subscription-changed ccb $2 - - - : after`);
  expect(snapshots).toEqual(["before", "between", READ, "after"]);
  expect(throughs).toEqual([0, 0, 1, 1]);
  expect(readEarly()).toBe(2);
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

const pane = {
  socket: "/tmp/tmux-1/default",
  server: 7,
  pane: "%2",
  truecolor: null,
};
test("a name, a focus change and empty discovery each receive their own replies", async () => {
  const { observer, say, lost, snapshots, timers, close } = observed();
  const name = observer.name(pane);
  say("%begin 1 1 0", "%end 1 1 0", "%session-window-changed $0 @3");
  const discovery = observer.managed(pane, "candybar-pane-test");
  say(
    "%begin 1 2 1",
    "%end 1 2 1",
    "%begin 1 3 1",
    "Q 7 %2 %work",
    "%end 1 3 1",
    "%begin 1 4 1",
    READ,
    "%end 1 4 1",
    "%begin 1 5 1",
    "%end 1 5 1",
    "%begin 1 6 1",
    "%end 1 6 1",
  );
  expect(await name).toBe("%work");
  expect(await discovery).toBe("");
  expect(snapshots).toEqual([READ]);
  const refused = observer.managed(pane, "candybar-pane-test");
  say("%begin 1 7 1", "permission denied", "%error 1 7 1");
  await expect(refused).rejects.toThrow("permission denied");
  expect(lost).toEqual([]);
  expect(timers.due()).toEqual([]);
  close();
});

test("a stalled or disconnected client fails every outstanding read and cancels their deadlines", async () => {
  const { observer, opts, timers, end, lost, say } = observed();
  const name = observer.name(pane);
  const discovery = observer.managed(pane, "candybar-pane-test");
  timers.fire();
  say("%begin 1 3 1", "Q 7 %2 late", "%end 1 3 1");
  await expect(name).rejects.toThrow("timed out");
  await expect(discovery).rejects.toThrow("timed out");
  expect(end).toHaveBeenCalledTimes(1);
  expect(lost).toHaveLength(1);
  expect(opts.signal?.aborted).toBe(true);
  expect(timers.due()).toEqual([]);
});

test("a client exit during discovery cannot be mistaken for an empty pane list", async () => {
  const { observer, finish, timers } = observed();
  const discovery = observer.managed(pane, "candybar-pane-test");
  await finish(OK);
  await expect(discovery).rejects.toThrow("ended");
  expect(timers.due()).toEqual([]);
});

test("a stationary transcript copy cannot pin a moving two-row footer", () => {
  const { observer, say, footers, timers, write } = observed();
  const bar = [ROW_MARK + "Model", ROW_MARK + "Cost"];
  const reply = (id: number, ...lines: string[]) =>
    say(`%begin 1 ${id} 1`, ...lines, `%end 1 ${id} 1`);
  reply(1);
  observer.follow(pane);
  expect(write.mock.calls.flat().join("")).toContain(
    "'capture-pane' '-p' '-t' '%2'",
  );
  reply(2, ...bar, ...bar, "");
  reply(3, READ);
  reply(4);
  const placed = () => printedRows(footers.at(-1)!.run, 2);
  expect(placed()).toEqual({ top: 2, rows: 2 });

  say(`%subscription-changed ccb $2 - - - : ${READ}\tA 123`);
  reply(5, ...bar, "%begin 1 2 1", "%end 1 2 1", ...bar, "");
  reply(6, READ);
  expect(placed()).toEqual({ top: 4, rows: 2 });
  // A final repaint within the same timestamp second produces no notice.
  timers.fire();
  reply(7, ...bar, "more", ...bar, "");
  reply(8, READ);
  expect(placed()).toEqual({ top: 3, rows: 2 });
  expect(timers.due()).toEqual([]);
  observer.follow(null);
  reply(9, READ);
  reply(10);
  expect(footers.at(-1)).toBeUndefined();
});

test("a capture cannot place a pane after the follower switches", () => {
  const { observer, say, footers } = observed();
  observer.follow(pane);
  observer.follow({ ...pane, pane: "%3" });
  say(
    "%begin 1 1 1",
    "%end 1 1 1",
    "%begin 1 2 1",
    ROW_MARK,
    "%end 1 2 1",
    "%begin 1 3 1",
    READ,
    "%end 1 3 1",
    "%begin 1 4 1",
    "%end 1 4 1",
    "%begin 1 5 1",
    "no visible footer",
    "%end 1 5 1",
    "%begin 1 6 1",
    READ,
    "%end 1 6 1",
  );
  expect(footers).toEqual([{ server: 7, pane: "%3", run: null }]);
});

test("a clipped footer cannot borrow an unmarked prompt row", () => {
  const visible = markedRows([
    ROW_MARK + "echo",
    "",
    "prompt",
    ROW_MARK + "first",
  ]);
  expect(printedRows(visible, 2)).toBeNull();
  expect(printedRows(visible, 1)).toEqual({ top: 3, rows: 1 });
});
