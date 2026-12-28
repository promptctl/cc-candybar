import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import {
  attachRelaunch,
  interruptUntilExit,
} from "../../src/daemon/attach-relaunch";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { heldClock } from "../helpers/held-clock";
import { contextOf } from "../helpers/main-renderer";
import { atTestEnd, testDir } from "../helpers/test-end";
import { tmuxCall } from "../helpers/tmux-guard";

// The keyboard step succeeds, or fails saying why, with Claude still
// running or not.
type Step = "spawns" | { readonly said: string; readonly alive: boolean };

// Where the click finds Claude. Outside tmux, the macOS keyboard ends as
// its step says. In tmux, pane %1's root process 4321 runs on ttys004,
// Claude exits at its second Ctrl+C, and `foreground` is whether the
// daemon's source edge finds Claude in that pane's foreground. A pane whose
// own command is Claude closes as Claude exits.
type Terminal =
  | { readonly kind: "keyboard"; readonly step: Step }
  | {
      readonly kind: "pane";
      readonly foreground: boolean;
      readonly closesOnExit: boolean;
    };
const CLAUDE_PANE: Terminal = {
  kind: "pane",
  foreground: true,
  closesOnExit: false,
};

// One staged click: a session record, a busy Claude, the native helper's
// inspection, and the terminal the restart's keys reach.
function relaunch(terminal: Terminal) {
  const home = testDir("ccb-relaunch-");
  function stage(name: string, text = "") {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o700 });
    return file;
  }
  const sid = sessionIdOf("00000000-0000-4000-8000-000000000001");
  const pid = 1234;
  const rootPid =
    terminal.kind === "pane" && terminal.closesOnExit ? pid : 4321;
  const options: string[] = [];
  const hint = { socket: "/test/tmux", pane: "%1", server: 9, truecolor: null };
  const keyboard = stage("bin/cc-candybar-window");
  const firstOnPath = stage("bin/claude");
  const executable = fs.realpathSync(stage("real/claude"));
  const helper = stage("bin/cc-candybar-native");
  const preload = stage("dist/attach-preload.cjs");
  stage("dist/cc-extra/src/bun-attach.js");
  stage("dist/cc-extra/bun-supervisor.cjs");
  stage(
    `.claude/sessions/${pid}.json`,
    JSON.stringify({
      pid,
      sessionId: sid,
      kind: "interactive",
      entrypoint: "cli",
      procStart: "start",
    }),
  );
  const base = contextOf(sid);
  const original = {
    ...base,
    hints: {
      ...base.hints,
      tmux: terminal.kind === "pane" ? hint : null,
      ssh: false,
      parentPid: pid,
      attachPid: undefined,
    },
    sighting: {
      ...base.sighting,
      sessionId: sid,
      agent: "claude-code",
      dataDir: undefined,
      pid,
      facts: { activity: "busy" as const, inputBlockedBy: "unsent draft" },
      workspace: { currentDir: home, projectDir: home, addedDirs: [] },
      transcript: { path: stage("saved.jsonl", "{}\n") },
    },
  };
  const protocol = "candybar-attach-session-v7";
  let restarted = false;
  const messages: string[] = [];
  const typed: string[] = [];
  const turns: string[] = [];
  // tmux as the click leaves it: the bar pane %2 is active, so a key that
  // names no pane lands there. Each pane's keys are kept with whether
  // Claude still ran as they arrived.
  const active = "%2";
  const panes = new Map<string, { keys: string[]; claudeRan: boolean }[]>();
  const received = (pane: string) => panes.get(pane) ?? [];
  const claudeRuns = () =>
    terminal.kind === "pane"
      ? received(hint.pane).filter(({ keys }) => keys[0] === "C-c").length < 2
      : terminal.step === "spawns" || terminal.step.alive;
  const peer = net.createServer((socket) => {
    socket.write(JSON.stringify({ protocol }) + "\n");
    createInterface({ input: socket }).on("line", (line) => {
      messages.push(line);
      restarted = true;
      socket.end("spawned\n");
    });
  });
  atTestEnd("the terminal helper", () => peer.close());
  const owner = String(process.pid);
  // The shell runs the typed line, which starts the helper it links.
  async function run(command: string) {
    typed.push(command);
    const [link, ...rest] = command.split(" ");
    expect(rest).toEqual(["attach-session", owner]);
    expect(fs.readlinkSync(link!)).toBe(helper);
    peer.listen(path.join(path.dirname(link!), "launch"));
    await once(peer, "listening");
  }
  const ok = (stdout: string) => ({
    ok: true as const,
    stdout,
    stderr: "",
    exitCode: 0,
  });
  const failed = (stderr: string) => ({
    ok: false as const,
    reason: "non-zero" as const,
    stdout: "",
    stderr,
    exitCode: 1,
    signal: null,
  });
  const click = attachRelaunch({
    sid,
    pid,
    keyboard,
    home,
    bundle: path.join(home, "dist/index.mjs"),
    searchPath: [path.dirname(firstOnPath), path.dirname(executable)].join(
      path.delimiter,
    ),
    launchId: "new-launch",
    active: () => true,
    release: () => () => {},
    clock: systemTimekeeper,
    alive: (asked) => {
      expect(asked).toBe(pid);
      return claudeRuns();
    },
    sourceEdges: {
      async inspect(pane, claims) {
        expect(terminal.kind).toBe("pane");
        expect(pane).toEqual({ pid: rootPid, tty: "/dev/ttys004" });
        expect(claims).toEqual([{ sid, pid }]);
        return terminal.kind === "pane" && terminal.foreground
          ? { kind: "confirmed", sid, pid, through: pid }
          : { kind: "unknown", reason: "no reported process in front" };
      },
    },
    inTurn: (keys, act) => {
      turns.push(keys.kind === "pane" ? keys.hint.pane : keys.kind);
      return act();
    },
    latest: () =>
      restarted
        ? {
            ...original,
            hints: {
              ...original.hints,
              launchId: "new-launch",
              parentPid: 5678,
              attachPid: 5678,
            },
            sighting: { ...original.sighting, pid: 5678 },
          }
        : original,
    launcher: {
      async launch({ bin, args }) {
        if (bin === helper) {
          expect(args).toEqual(["attach-session", "--inspect", String(pid)]);
          return ok(
            JSON.stringify({
              protocol,
              birth: "1.2",
              executable,
              argv: ["claude", "--model", "opus"],
            }),
          );
        }
        if (terminal.kind === "pane") {
          expect(bin).toBe("tmux");
          const call = tmuxCall(args);
          expect(call).toMatchObject({
            socket: hint.socket,
            server: hint.server,
          });
          for (const [name, ...words] of call.commands) {
            if (name === "display") {
              expect(words).toEqual([
                "-p",
                "-t",
                hint.pane,
                "#{pane_pid} #{pane_tty}",
              ]);
              return ok(`${rootPid} /dev/ttys004\n`);
            }
            if (name === "show-options") {
              expect(words).toEqual([
                "-pqv",
                "-t",
                hint.pane,
                "remain-on-exit",
              ]);
              continue;
            }
            if (name === "set-option") {
              if (words[3] === "pane-died") {
                expect(words).toEqual(
                  words[0] === "-pu"
                    ? ["-pu", "-t", hint.pane, "pane-died"]
                    : ["-po", "-t", hint.pane, "pane-died", ""],
                );
                options.push(words[0] === "-pu" ? "restore hook" : "hold hook");
                continue;
              }
              expect(words.slice(1, 4)).toEqual([
                "-t",
                hint.pane,
                "remain-on-exit",
              ]);
              options.push(words[0] === "-pu" ? "inherit" : words[4]!);
              continue;
            }
            if (name === "respawn-pane") {
              expect(words).toEqual(["-t", hint.pane, expect.any(String)]);
              expect(options).toEqual(["hold hook", "on"]);
              expect(claudeRuns()).toBe(false);
              await run(words[2]!);
              continue;
            }
            expect(name).toBe("send-keys");
            const [pane, keys] =
              words[0] === "-t" ? [words[1]!, words.slice(2)] : [active, words];
            if (pane === hint.pane && terminal.closesOnExit && !claudeRuns())
              return failed(`can't find pane: ${pane}`);
            panes.set(pane, [
              ...received(pane),
              { keys, claudeRan: claudeRuns() },
            ]);
            const line = received(hint.pane).at(-2)?.keys;
            if (pane === hint.pane && keys[0] === "Enter" && line)
              await run(line.at(-1)!);
          }
          return ok("");
        }
        expect(bin).toBe(keyboard);
        expect(args.slice(0, 4)).toEqual([
          "restart",
          String(pid),
          "1.2",
          owner,
        ]);
        const { step } = terminal;
        if (step !== "spawns") {
          typed.push(args[4]!);
          return failed(step.said);
        }
        await run(args[4]!);
        return ok("");
      },
    },
  });
  return {
    click,
    options,
    messages,
    typed,
    turns,
    received,
    active,
    sid,
    firstOnPath,
    preload,
  };
}

// The restart's keys and the native helper meet on the host's private
// socket. Outside tmux the macOS keyboard types into the terminal in front.
// In tmux the keys go to Claude's own pane by its id, while the bar pane the
// click came from is tmux's active pane.
test.each([{ kind: "keyboard", step: "spawns" } as const, CLAUDE_PANE])(
  "Juiced restarts a busy Claude through the same terminal ($kind)",
  async (terminal) => {
    const {
      click,
      messages,
      typed,
      turns,
      received,
      active,
      sid,
      firstOnPath,
      preload,
    } = relaunch(terminal);
    await click;
    expect(typed).toEqual([
      expect.stringMatching(
        new RegExp(
          `^/tmp/candybar-resume-\\w{6}/juiced attach-session ${process.pid}$`,
        ),
      ),
    ]);
    expect(received(active)).toEqual([]);
    if (terminal.kind === "pane") {
      expect(turns).toEqual(["%1"]);
      // Claude exits at its second Ctrl+C, and the line goes in only after.
      expect(received("%1")).toEqual([
        { keys: ["C-c"], claudeRan: true },
        { keys: ["C-c"], claudeRan: true },
        { keys: ["-l", typed[0]], claudeRan: false },
        { keys: ["Enter"], claudeRan: false },
      ]);
    } else {
      expect(turns).toEqual(["keyboard"]);
      expect(received("%1")).toEqual([]);
    }
    expect(messages).toHaveLength(1);
    const plan = JSON.parse(messages[0]!);
    expect(plan).toMatchObject({
      program: firstOnPath,
      resume: ["--model", "opus", "--resume", sid],
      preload: ["BUN_OPTIONS", `--preload ${preload}`],
    });
    const changes = Object.fromEntries(plan.env);
    expect(changes).toMatchObject({
      CLAUDE_CONFIG_DIR: null,
      CLAUDE_CODE_SESSION_ID: null,
      CC_EXTRA_ATTACHED_PID: null,
      CC_CANDYBAR_LAUNCH_ID: "new-launch",
    });
    for (const key of ["TMUX", "TMUX_PANE", "TERM_PROGRAM", "PATH"])
      expect(changes).not.toHaveProperty(key);
  },
);

// A keyboard failure says how to resume only when Claude's process has
// exited. Before that, Claude is still running in its terminal.
test("a restart that fails before Claude exits leaves no resume advice", async () => {
  const said = "Select the terminal running this Claude session and try again";
  const { click } = relaunch({
    kind: "keyboard",
    step: { said, alive: true },
  });
  await expect(click).rejects.toThrow(said);
  await expect(click).rejects.not.toThrow(/Resume|has exited/);
});

test("a restart that fails after Claude exits gives the copied resume line", async () => {
  const said = "The selected terminal changed during restart";
  const { click, sid, typed } = relaunch({
    kind: "keyboard",
    step: { said, alive: false },
  });
  await expect(click).rejects.toThrow(
    new RegExp(
      `${said}\\. Claude Code has exited\\. Clear any partial command in its terminal, then run .*--resume ${sid}$`,
    ),
  );
  await expect(click).rejects.not.toThrow(/CC_CANDYBAR_LAUNCH_ID/);
  expect(typed).toHaveLength(1);
});

// A pane hint that is not Claude's terminal, or a Claude suspended behind
// another program, would send its Ctrl+C to some other program.
test("a pane where Claude is not in front takes no key", async () => {
  const { click, received, active } = relaunch({
    kind: "pane",
    foreground: false,
    closesOnExit: false,
  });
  await expect(click).rejects.toThrow(
    "Claude Code was not confirmed in the foreground of tmux pane %1: no reported process in front",
  );
  await expect(click).rejects.not.toThrow(/Resume|has exited/);
  expect([received("%1"), received(active)]).toEqual([[], []]);
});

test("a direct Claude pane restarts the attached client in place and restores inheritance", async () => {
  const { click, options, received, messages, sid } = relaunch({
    kind: "pane",
    foreground: true,
    closesOnExit: true,
  });
  await click;
  expect(received("%1")).toEqual([
    { keys: ["C-c"], claudeRan: true },
    { keys: ["C-c"], claudeRan: true },
  ]);
  expect(options).toEqual(["hold hook", "on", "restore hook", "inherit"]);
  expect(JSON.parse(messages[0]!).resume).toEqual([
    "--model",
    "opus",
    "--resume",
    sid,
  ]);
});

// The pane gives up on a Claude that outlasts its Ctrl+C at the same limit
// the keyboard does, and types nothing after.
test("Ctrl+C repeats until the agent exits, and stops at the keyboard's limit", async () => {
  const interrupted = (exitsAfter: number) => {
    const clock = heldClock(new Date(0));
    const at: number[] = [];
    const pressed = interruptUntilExit(
      clock,
      "Claude Code",
      () => at.length < exitsAfter,
      async () => {
        at.push(clock.now());
        return { ok: true };
      },
    );
    return { clock, at, pressed };
  };
  const exits = interrupted(2);
  await exits.clock.settle(1_000);
  await expect(exits.pressed).resolves.toEqual({ ok: true });
  expect(exits.at).toEqual([0, 160]);

  const stuck = interrupted(Infinity);
  await stuck.clock.settle(7_999);
  expect(stuck.at).toHaveLength(50);
  await stuck.clock.settle(1);
  await expect(stuck.pressed).resolves.toEqual({
    ok: false,
    reason: "Claude Code did not exit after Ctrl+C",
  });
  expect(stuck.at).toHaveLength(50);
});
