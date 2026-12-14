import type { ChannelOpts, LaunchResult } from "../../src/proc/launcher";
import { productionTmuxServerObserver } from "../../src/daemon/tmux-server-observer";
import { handTimers } from "../helpers/hand-timers";

// One control client, as tmux speaks to it: each `say` is a line it prints.
function observed() {
  let opts!: ChannelOpts;
  let finish!: (exit: LaunchResult) => void;
  const write = jest.fn(),
    end = jest.fn();
  const snapshots: string[] = [];
  const lost: string[] = [];
  // The first loss, awaited as the client's end reports it.
  const loss = Promise.withResolvers<string>();
  const close = productionTmuxServerObserver({
    clock: handTimers().clock,
    launchChannel: (given) => {
      opts = given;
      return {
        pid: 41,
        write,
        end,
        ended: new Promise<LaunchResult>((resolve) => (finish = resolve)),
      };
    },
  }).observe("/tmp/tmux-1/default", {
    snapshot: (raw) => snapshots.push(raw),
    lost: (why) => {
      lost.push(why);
      loss.resolve(why);
    },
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
    finish,
    loss: loss.promise,
  };
}

const READ = "B 7\tP %1 $1 1 1 0 1 1 45 /dev/ttys001\tS $1\tE 7";

test("one control client per server, which moves no size and takes no pane output, subscribes to the whole read", () => {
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
  expect(write.mock.calls).toEqual([
    [
      expect.stringMatching(
        /^refresh-client -B 'ccb::B #\{pid\}\t.*E #\{pid\}'\n$/,
      ),
    ],
  ]);
  // The client tells its own row apart by its pid.
  expect(write.mock.calls[0]![0]).toContain(
    "#{==:#{client_pid},41},S #{session_id},",
  );
});

test("a changed subscription is the snapshot, from any session", () => {
  const { say, snapshots } = observed();
  say(`%subscription-changed ccb $2 - - - : ${READ}`);
  expect(snapshots).toEqual([READ]);
});

test("a focus move reads the server at once; another notification waits for the subscription", () => {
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
    expect(write.mock.calls).toEqual([
      [
        expect.stringMatching(
          /^display-message -p 'B #\{pid\}\t.*E #\{pid\}'\n$/,
        ),
      ],
    ]);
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
  ["that it ended", "", ["%exit"], "tmux control client ended"],
])(
  "the client's end loses the server with %s",
  async (_, stderr, stdout, why) => {
    const { opts, say, finish, loss } = observed();
    opts.heard.stderr(stderr);
    say(...stdout);
    finish({ ok: true, stdout: "", stderr: "", exitCode: 0 });
    expect(await loss).toBe(why);
  },
);

test("a launch that fails loses the server with the launcher's reason", async () => {
  const { finish, loss } = observed();
  finish({
    ok: false,
    reason: "spawn-error",
    error: "spawn tmux ENOENT",
    stdout: "",
    stderr: "",
    exitCode: null,
    signal: null,
  });
  expect(await loss).toContain("ENOENT");
});

test("closing the observation ends the client", () => {
  const { close, end } = observed();
  close();
  expect(end).toHaveBeenCalledTimes(1);
});
