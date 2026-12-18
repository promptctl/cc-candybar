import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { attachRelaunch } from "../../src/daemon/attach-relaunch";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { contextOf } from "../helpers/main-renderer";
import { atTestEnd, testDir } from "../helpers/test-end";

// The keyboard step succeeds, or fails saying why, with Claude still
// running or not.
type Step = "spawns" | { readonly said: string; readonly alive: boolean };

// One staged click: a session record, a busy Claude, the native helper's
// inspection and the macOS keyboard, with the keyboard step as given.
function relaunch(inPane: boolean, step: Step) {
  const home = testDir("ccb-relaunch-");
  function stage(name: string, text = "") {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o700 });
    return file;
  }
  const sid = sessionIdOf("00000000-0000-4000-8000-000000000001");
  const pid = 1234;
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
  const typed: string[] = [];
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
    alive: () => step === "spawns" || step.alive,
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
        expect(bin).toBe(keyboard);
        const owner = String(process.pid);
        expect(args.slice(0, 4)).toEqual(["restart", String(pid), "1.2", owner]);
        const command = args[4]!;
        typed.push(command);
        const [link, ...rest] = command.split(" ");
        expect(rest).toEqual(["attach-session", owner]);
        expect(fs.readlinkSync(link!)).toBe(helper);
        if (step !== "spawns")
          return {
            ok: false as const,
            reason: "non-zero" as const,
            stdout: "",
            stderr: step.said,
            exitCode: 1,
            signal: null,
          };
        peer.listen(path.join(path.dirname(link!), "launch"));
        await once(peer, "listening");
        return ok("");
      },
    },
  });
  return { click, messages, typed, sid, firstOnPath, preload };
}

// The macOS keyboard and native helper meet on the host's private socket.
// A pane in the report must make no difference to how this click works.
test.each([false, true])(
  "Juiced restarts a busy Claude through the same terminal (tmux %s)",
  async (inPane) => {
    const { click, messages, sid, firstOnPath, preload } = relaunch(
      inPane,
      "spawns",
    );
    await click;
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

// A keyboard failure says how to resume only when Claude's process has
// exited. Before that, Claude is still running in its terminal.
test("a restart that fails before Claude exits leaves no resume advice", async () => {
  const said = "Select the terminal running this Claude session and try again";
  const { click } = relaunch(false, { said, alive: true });
  await expect(click).rejects.toThrow(said);
  await expect(click).rejects.not.toThrow(/Resume|has exited/);
});

test("a restart that fails after Claude exits gives the copied resume line", async () => {
  const said = "The selected terminal changed during restart";
  const { click, sid, typed } = relaunch(false, { said, alive: false });
  await expect(click).rejects.toThrow(
    new RegExp(
      `${said}\\. Claude Code has exited\\. Clear any partial command in its terminal, then run .*--resume ${sid}$`,
    ),
  );
  await expect(click).rejects.not.toThrow(/CC_CANDYBAR_LAUNCH_ID/);
  expect(typed).toHaveLength(1);
});
