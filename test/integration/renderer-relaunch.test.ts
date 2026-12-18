import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import {
  attachRelaunch,
  restartTerminalOf,
} from "../../src/daemon/attach-relaunch";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { contextOf } from "../helpers/main-renderer";
import { atTestEnd, testDir } from "../helpers/test-end";
import { tmuxCall } from "../helpers/tmux-guard";

// The restart's keys and the native helper meet on the host's private
// socket. Outside tmux the macOS keyboard types them into the terminal in
// front. In tmux they go to Claude's own pane by its id, while the bar pane
// the click came from is tmux's active pane.
test.each([false, true])(
  "Juiced restarts a busy Claude through the same terminal (tmux %s)",
  async (inPane) => {
    const home = testDir("ccb-relaunch-");
    function stage(name: string, text = "") {
      const file = path.join(home, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text, { mode: 0o700 });
      return file;
    }
    const sid = sessionIdOf("00000000-0000-4000-8000-000000000001");
    const pid = 1234;
    const hint = {
      socket: "/test/tmux",
      pane: "%1",
      server: 9,
      truecolor: null,
    };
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
        pidDomain: "test",
      }),
    );
    const base = contextOf(sid);
    const original = {
      ...base,
      hints: {
        ...base.hints,
        tmux: inPane ? hint : null,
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
    const protocol = "candybar-attach-session-v6";
    let restarted = false;
    const messages: string[] = [];
    const peer = net.createServer((socket) => {
      socket.write(JSON.stringify({ protocol }) + "\n");
      createInterface({ input: socket }).on("line", (line) => {
        messages.push(line);
        restarted = true;
        socket.end("spawned\n");
      });
    });
    atTestEnd("the terminal helper", () => peer.close());
    const ok = (stdout: string) => ({
      ok: true as const,
      stdout,
      stderr: "",
      exitCode: 0,
    });
    // tmux as the click leaves it: the bar pane is active, so a key that
    // names no pane lands there. Claude exits at its second Ctrl+C, and the
    // shell in its pane runs what is typed there once it has.
    const active = "%2";
    const panes = new Map<string, string[][]>();
    let presses = 0;
    const claudeRuns = () => presses < 2;
    const typedWhileRunning: string[][] = [];
    let keyboardUsed = false;
    async function helperStartsIn(dir: string) {
      expect(fs.readlinkSync(path.join(dir, "juiced"))).toBe(helper);
      peer.listen(path.join(dir, "launch"));
      await once(peer, "listening");
    }
    await attachRelaunch({
      sid,
      pid,
      terminal: restartTerminalOf(original.hints.tmux, keyboard),
      running: (asked) => {
        expect(asked).toBe(pid);
        return claudeRuns();
      },
      home,
      bundle: path.join(home, "dist/index.mjs"),
      searchPath: [path.dirname(firstOnPath), path.dirname(executable)].join(
        path.delimiter,
      ),
      launchId: "new-launch",
      active: () => true,
      release: () => () => {},
      clock: systemTimekeeper,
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
          if (bin === "tmux") {
            const call = tmuxCall(args);
            expect(call).toMatchObject({
              socket: hint.socket,
              server: hint.server,
            });
            for (const [name, ...words] of call.commands) {
              expect(name).toBe("send-keys");
              const [pane, keys] =
                words[0] === "-t"
                  ? [words[1]!, words.slice(2)]
                  : [active, words];
              const received = [...(panes.get(pane) ?? []), keys];
              panes.set(pane, received);
              if (pane !== hint.pane) continue;
              if (keys[0] === "C-c") presses += 1;
              else if (claudeRuns()) typedWhileRunning.push(keys);
              else if (keys[0] === "Enter")
                await helperStartsIn(
                  path.dirname(received.at(-2)!.at(-1)!.split(" ")[0]!),
                );
            }
            return ok("");
          }
          expect(bin).toBe(keyboard);
          keyboardUsed = true;
          expect(args).toEqual([
            "restart",
            String(pid),
            "1.2",
            expect.any(String),
            String(process.pid),
          ]);
          await helperStartsIn(args[3]!);
          return ok("");
        },
      },
    });
    expect(keyboardUsed).toBe(!inPane);
    expect(typedWhileRunning).toEqual([]);
    expect(panes.get(active)).toBeUndefined();
    expect(panes.get(hint.pane)).toEqual(
      inPane
        ? [
            ["C-c"],
            ["C-c"],
            [
              "-l",
              expect.stringMatching(
                new RegExp(
                  `^/tmp/candybar-resume-\\w{6}/juiced attach-session ${process.pid}$`,
                ),
              ),
            ],
            ["Enter"],
          ]
        : undefined,
    );
    expect(messages).toHaveLength(1);
    const plan = JSON.parse(messages[0]!);
    expect(plan).toMatchObject({
      session: sid,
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
