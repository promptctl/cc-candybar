import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import { productionTmuxServerObserver } from "../../src/daemon/tmux-server-observer";
import { handTimers } from "../helpers/hand-timers";

const FORMAT = "B #{pid}\t#{S:#{session_id}}";
const SUBSCRIBE = `'refresh-client' '-B' 'ccb::${FORMAT}'\n`;
const EXPAND = `'display-message' '-p' '${FORMAT}'\n`;
const READ = "B 7\t$1\t$2";
const OK: LaunchResult = { ok: true, stdout: "", stderr: "", exitCode: 0 };

// The control clients an observation launches, as tmux speaks to them: each
// `say` is a line the client prints, each `finish` how it ended.
function observed() {
  const clients: Array<{
    opts: ChannelOpts;
    write: jest.Mock;
    end: jest.Mock;
    ended: Promise<LaunchResult>;
    finish: (exit: LaunchResult) => void;
    say: (...lines: string[]) => void;
  }> = [];
  const snapshots: string[] = [];
  const lost: string[] = [];
  const close = productionTmuxServerObserver({
    clock: handTimers().clock,
    launchChannel: (opts) => {
      const exit = Promise.withResolvers<LaunchResult>();
      const client = {
        opts,
        write: jest.fn(),
        end: jest.fn(),
        ended: exit.promise,
        finish: exit.resolve,
        say: (...lines: string[]) =>
          opts.heard.stdout(lines.map((line) => line + "\n").join("")),
      };
      clients.push(client);
      return { pid: 40 + clients.length, ...client };
    },
  }).observe("/tmp/tmux-1/default", FORMAT, {
    snapshot: (raw) => snapshots.push(raw),
    lost: (why) => lost.push(why),
  });
  // The latest client ends, and whatever its end leads to has run.
  const end = async (exit: LaunchResult, ...stdout: string[]) => {
    const [client] = clients.slice(-1);
    client!.say(...stdout);
    client!.finish(exit);
    await client!.ended;
  };
  return { clients, snapshots, lost, close, end };
}

test("one control client per server, which moves no size and takes no pane output, subscribes to the format", () => {
  const { clients } = observed();
  expect(clients).toHaveLength(1);
  expect(clients[0]!.opts.bin).toBe("tmux");
  expect(clients[0]!.opts.args).toEqual([
    "-S",
    "/tmp/tmux-1/default",
    "-N",
    "-C",
    "attach-session",
    "-E",
    "-f",
    "ignore-size,no-output,no-detach-on-destroy",
  ]);
  expect(clients[0]!.write.mock.calls).toEqual([[SUBSCRIBE]]);
});

test("a changed subscription is the snapshot, from any session", () => {
  const { clients, snapshots } = observed();
  clients[0]!.say(`%subscription-changed ccb $2 - - - : ${READ}`);
  expect(snapshots).toEqual([READ]);
});

test("a focus move reads the server at once and has the subscription send at its next tick; another notification waits for the subscription", () => {
  const { clients, snapshots } = observed();
  const [{ say, write }] = clients as [(typeof clients)[0]];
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
  const { clients, lost } = observed();
  clients[0]!.say(
    "%begin 1 3 1",
    "parse error: unknown command: x",
    "%error 1 3 1",
  );
  expect(lost).toEqual(["parse error: unknown command: x"]);
});

test("a client detached after it read the server attaches again, and the server is lost when tmux refuses the new client", async () => {
  const { clients, lost, end } = observed();
  await end(OK, `%subscription-changed ccb $2 - - - : ${READ}`, "%exit");
  expect(lost).toEqual([]);
  expect(clients).toHaveLength(2);
  expect(clients[1]!.opts.args).toEqual(clients[0]!.opts.args);
  expect(clients[1]!.write.mock.calls).toEqual([[SUBSCRIBE]]);
  clients[1]!.opts.heard.stderr("no server running on /tmp/tmux-1/default\n");
  await end({ ...OK, ok: false, reason: "non-zero", exitCode: 1, signal: null });
  expect(lost).toEqual(["no server running on /tmp/tmux-1/default"]);
  expect(clients).toHaveLength(2);
});

test.each([
  [
    "what tmux said",
    "no server running on /tmp/tmux-1/default\n",
    [],
    "no server running on /tmp/tmux-1/default",
  ],
  ["that it ended", "", ["%exit"], "tmux control client ended"],
])(
  "a client that ends before it read the server loses the server with %s",
  async (_, stderr, stdout, why) => {
    const { clients, lost, end } = observed();
    clients[0]!.opts.heard.stderr(stderr);
    await end(OK, ...stdout);
    expect(lost).toEqual([why]);
    expect(clients).toHaveLength(1);
  },
);

test("a launch that fails loses the server with the launcher's reason", async () => {
  const { lost, end } = observed();
  await end({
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

test("closing the observation ends the client, whose end then loses nothing", async () => {
  const { clients, close, lost, end } = observed();
  clients[0]!.say(`%subscription-changed ccb $2 - - - : ${READ}`);
  close();
  expect(clients[0]!.end).toHaveBeenCalledTimes(1);
  await end(OK, "%exit");
  expect(lost).toEqual([]);
  expect(clients).toHaveLength(1);
});
