// [LAW:verifiable-goals] `cc-candybar launch` on a real terminal: the agent
// has the terminal as if started alone (what is typed reaches it, and it
// reads the pane's size), its bar pane opens before it reports anything, and
// the moment it exits the bar pane closes and the launch exits with its
// status. Agents launched side by side, each in a window the ▶ button's own
// opener opens, each live their own life: one exiting closes its own bar
// pane and no other. A program that is not there, one that cannot run,
// and a directory that is not there each say why at once, with a shell's
// status.

import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { logLines } from "../../../scripts/lib/daemon/log";
import { systemTimekeeper } from "../../../scripts/lib/system-clock";
import {
  STARTABLE_AGENTS,
  startableAgentOf,
} from "../../../src/agents/registry";
import { openAgentWindow } from "../../../src/daemon/agent-window";
import type { SessionId } from "../../../src/daemon/foundations/session-id";
import { UNMETERED } from "../../../src/proc/stats-handle";
import { systemLauncher } from "../../../src/proc/system-launcher";
import type { EffectId } from "../../../src/renderer-interface/interface";
import type { TmuxHint } from "../../../src/tmux-hint";
import { candybarCommandOf } from "../../../src/package-layout";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import {
  atTestEnd,
  eventually,
  quotedInFailure,
  testDir,
} from "../../helpers/test-end";

const run = promisify(execFile);
const TMUX_SERVER = `ccblaunch${process.pid}`;

const tmux = (...args: string[]) =>
  run("tmux", ["-L", TMUX_SERVER, ...args]).then((r) => r.stdout.trim());

// The command from source, as the daemon's tier runs it: node with tsx's
// loader over src/index.ts.
const tsxLoader = pathToFileURL(
  createRequire(path.join(process.cwd(), "package.json")).resolve("tsx"),
).href;
const launchCommand = [
  process.execPath,
  "--import",
  tsxLoader,
  path.join(process.cwd(), "src", "index.ts"),
  "launch",
];

// The variable naming the file a stub agent writes its environment to as it
// starts, as JSON.
const ENV_RECORD = "CCB_STUB_ENV_RECORD";

// [LAW:one-source-of-truth] A stub for the program of every agent candybar
// can start, named as its definition names it, that records its environment
// where ENV_RECORD names, then answers each typed line with the line and the
// terminal's size until it is interrupted. It is a Node program, not a shell
// script: dash drops every name that is not a shell identifier from what it
// passes on, so a shell stub would hide what the launch gave the agent.
function stubAgent(root: string): string {
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  for (const { launchable } of STARTABLE_AGENTS) {
    const agent = path.join(bin, launchable.launch.program);
    fs.writeFileSync(
      agent,
      `#!${process.execPath}\n` +
        'const fs = require("fs");\n' +
        `const record = process.env.${ENV_RECORD};\n` +
        "if (record) fs.writeFileSync(record, JSON.stringify(process.env));\n" +
        'require("readline").createInterface({ input: process.stdin }).on("line", (line) =>\n' +
        "  console.log(`got:${line} size:${process.stdout.rows} ${process.stdout.columns}`),\n" +
        ");\n",
    );
    fs.chmodSync(agent, 0o755);
  }
  return bin;
}

// The panes of the window `paneId` is in, or of the whole server, as a set
// sorted for comparison.
const panesOf = async (...scope: string[]): Promise<string[]> =>
  (await tmux("list-panes", ...scope, "-F", "#{pane_id}")).split("\n").sort();
const windowOf = (paneId: string) => panesOf("-t", paneId);

// A private tmux server's one session over an isolated daemon of the built
// bundle, whose bar draws as a tmux pane beside each launched agent, shown
// to a client.
async function proofSession(
  // What the clicked session's environment holds beside the proof's own.
  sessionExtra: Readonly<Record<string, string>> = {},
) {
  const root = testDir("ccb-launch-");
  const daemonEnv = prepareIsolatedDaemonEnv("ccb-launch-");
  const { daemonAt } = await import("../../../scripts/lib/daemon/process");
  await spawnDaemonWithEnv(
    daemonEnv.env,
    daemonAt(path.join(process.cwd(), "dist", "index.mjs")),
  );
  // [LAW:nothing-unseen] Whatever wait fails, the failure says what the
  // daemon logged meanwhile.
  quotedInFailure("what the daemon logged", {
    mark: () => logLines(daemonEnv.env).length,
    since: (mark) => logLines(daemonEnv.env).slice(mark),
  });
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const configPath = path.join(root, "config.json5");
  fs.writeFileSync(configPath, '{ globals: { renderer: "tmux" } }\n');
  const stubs = stubAgent(root);
  const env = { ...daemonEnv.env, CC_CANDYBAR_CONFIG: configPath };
  // The command a ▶ button names: the client of the built package, as an
  // install runs it.
  const command = candybarCommandOf(
    path.join(process.cwd(), "dist", "index.mjs"),
  );
  // The clicked session's environment, the stubs first on its PATH.
  const sessionEnv = {
    ...env,
    ...sessionExtra,
    PATH: `${stubs}:${process.env.PATH}`,
  };

  // The private server's one session: its end is the server's.
  await tmux("kill-session", "-t", "proof").catch(() => {});
  atTestEnd("the proof tmux server", async () => {
    await tmux("kill-session", "-t", "proof").catch(() => {});
  });
  // The server's environment is the pane's: the isolated daemon's. It reads
  // no tmux config, so no hook of the machine's (one that respawns a pane
  // that died, say) acts on the panes the launches open and close.
  await run(
    "tmux",
    [
      "-L",
      TMUX_SERVER,
      "-f",
      "/dev/null",
      "new-session",
      "-d",
      "-s",
      "proof",
      "-x",
      "100",
      "-y",
      "30",
      "-c",
      workspace,
    ],
    { env },
  );
  // A client on the session, so its window is shown: the bar paints only
  // for panes a person could see.
  const client = spawn(
    "tmux",
    ["-L", TMUX_SERVER, "-C", "attach-session", "-t", "proof"],
    {
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  atTestEnd("the proof tmux client", async () => {
    client.kill("SIGKILL");
  });
  // The session whose ▶ button is clicked: the private server's one pane.
  const clicked: TmuxHint = {
    socket: await tmux("display-message", "-p", "#{socket_path}"),
    server: Number(await tmux("display-message", "-p", "#{pid}")),
    pane: await tmux("display-message", "-p", "-t", "proof", "#{pane_id}"),
    truecolor: null,
  };
  const ending = new AbortController();
  atTestEnd("the launcher the ▶ button opens windows with", () =>
    ending.abort(),
  );
  const button = {
    launcher: systemLauncher(
      {
        inherited: process.env,
        signal: ending.signal,
        stats: UNMETERED,
        observeWarnings: () => {},
      },
      systemTimekeeper,
    ),
    environmentOf: () => ({ kind: "ok", value: sessionEnv }) as const,
  };
  const windows = async () =>
    (await tmux("list-windows", "-a", "-F", "#{window_id}")).split("\n");
  return {
    // `agent` launched from the clicked session's ▶ button, through the
    // button's own opener: the window it opens beside the clicked session's,
    // which becomes the one the client shows, and the agent's pane, the first
    // of it (tmux numbers panes as it opens them, and the bar pane opens
    // after).
    launch: async (agent: string): Promise<string> => {
      const before = await windows();
      const opened = await openAgentWindow(button, {
        id: 1 as EffectId,
        kind: "launch-agent",
        session: "clicked" as SessionId,
        agent: startableAgentOf(agent)!.id,
        pane: clicked,
        dir: workspace,
        command,
      });
      expect(opened.outcome).toEqual({ kind: "ok" });
      const [window] = (await windows()).filter((w) => !before.includes(w));
      const panes = await panesOf("-t", window!);
      return panes.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))[0]!;
    },
    // [LAW:no-ambient-temporal-coupling] The daemon writes its line on its
    // own turn, so a test waits for it.
    logged: (line: RegExp) =>
      eventually(
        async () => logLines(daemonEnv.env).some((l) => line.test(l)),
        `the daemon to log ${line}`,
      ),
  };
}

// The bar pane the launch in `paneId` opened beside it, once it has.
async function barBeside(paneId: string): Promise<string> {
  let panes: string[] = [];
  await eventually(
    async () => (panes = await windowOf(paneId)).length === 2,
    () =>
      `the bar pane to open beside ${paneId}; its window holds ${panes.join(" ")}`,
  );
  return panes.find((pane) => pane !== paneId)!;
}

// Whether the agent in `paneId` answers what is typed to it, as the stub
// does while it runs.
async function answers(paneId: string, line: string): Promise<void> {
  await tmux("send-keys", "-t", paneId, line, "Enter");
  const [rows, cols] = (
    await tmux(
      "display-message",
      "-p",
      "-t",
      paneId,
      "#{pane_height} #{pane_width}",
    )
  ).split(" ");
  let shown = "";
  await eventually(
    async () =>
      (shown = await tmux("capture-pane", "-p", "-t", paneId)).includes(
        `got:${line} size:${rows} ${cols}`,
      ),
    () =>
      `the agent in ${paneId} to answer what was typed; the pane shows: ${JSON.stringify(shown)}`,
  );
}

// The agent in `paneId` interrupted: its launch exited with a shell's
// status, kept on screen as a failed launch's window keeps it, and its bar
// pane is gone from the server.
async function interrupted(paneId: string, bar: string): Promise<void> {
  await tmux("send-keys", "-t", paneId, "C-c");
  let status = "";
  await eventually(
    async () =>
      (status = await tmux(
        "display-message",
        "-p",
        "-t",
        paneId,
        "#{pane_dead} #{pane_dead_status}",
      )) === "1 130",
    () =>
      `the launch in ${paneId} to exit with 130; tmux says dead and status: ${status}`,
  );
  let panes: string[] = [];
  await eventually(
    async () => !(panes = await panesOf("-a")).includes(bar),
    () =>
      `the bar pane ${bar} beside ${paneId} to close; the server holds ${panes.join(" ")}`,
  );
}

test("agents launched side by side each have the terminal and a bar pane of their own, and each exit closes only its own", async () => {
  const proof = await proofSession();
  // No statusline report is ever sent: the stub agents have none.
  const claude = await proof.launch("claude-code");
  const claudeBar = await barBeside(claude);
  await proof.logged(/session launched sid=\S+ agent=claude-code/);
  await answers(claude, "hello");

  const agy = await proof.launch("antigravity");
  const agyBar = await barBeside(agy);
  await proof.logged(/session launched sid=\S+ agent=antigravity/);
  expect(await windowOf(claude)).toEqual([claude, claudeBar].sort());

  await interrupted(claude, claudeBar);
  await proof.logged(/launch ended agent=claude-code/);
  // The other agent runs on, its own bar pane still beside it.
  await answers(agy, "still-here");
  expect(await windowOf(agy)).toEqual([agy, agyBar].sort());

  await interrupted(agy, agyBar);
  await proof.logged(/launch ended agent=antigravity/);
}, 120_000);

test("a session whose environment is far past what one tmux command carries launches its agent with every variable of it, names no shell could set included", async () => {
  const record = path.join(testDir("ccb-launch-env-"), "env.json");
  // Many variables of a kilobyte each, so the whole is about five times what
  // one tmux command message carries while each stays far below the longest
  // single argument a kernel takes. Their values hold every character a shell
  // reads specially.
  const hazards = `'"\\$HOME \`id\` $(id) ; & | * ? ~ # ! %\n\ttab é 🍬`;
  const large: Record<string, string> = Object.fromEntries(
    Array.from({ length: 80 }, (_, i) => [
      `CCB_LARGE_${i}`,
      `${i}:${hazards}`.padEnd(1024, "x"),
    ]),
  );
  large["CCB_EMPTY"] = "";
  // Names that are no shell identifier, which dash drops from what it passes
  // on: an exported bash function, and a name with `-` and `.`.
  large["BASH_FUNC_ccb_fn%%"] = "() {  echo ccb\n}";
  large["ccb-not.an_identifier"] = "kept";
  large[ENV_RECORD] = record;
  const proof = await proofSession(large);
  const agent = await proof.launch("claude-code");
  const bar = await barBeside(agent);
  await eventually(
    async () => fs.existsSync(record),
    "the launched agent to record its environment",
  );
  const seen = JSON.parse(fs.readFileSync(record, "utf8")) as Record<
    string,
    string
  >;
  expect(
    Object.fromEntries(Object.keys(large).map((name) => [name, seen[name]])),
  ).toEqual(large);
  // The window took its program out of tmux as it started: the server holds
  // no copy of the environment.
  expect(await tmux("list-buffers", "-F", "#{buffer_name}")).toBe("");
  await answers(agent, "hello");
  await interrupted(agent, bar);
}, 120_000);

test("an agent that is not there is said at once, with a shell's status", () => {
  const root = testDir("ccb-launch-missing-");
  const empty = path.join(root, "bin");
  fs.mkdirSync(empty);
  const ran = spawnSync(
    launchCommand[0]!,
    [...launchCommand.slice(1), "claude-code"],
    {
      env: { ...process.env, PATH: empty },
      cwd: root,
      encoding: "utf8",
    },
  );
  expect(ran.status).toBe(127);
  expect(ran.stderr).toContain(
    "cc-candybar launch: could not start Claude Code: claude is not on PATH",
  );
});

test("a program found that cannot run is said at once, with a shell's status", () => {
  const root = testDir("ccb-launch-unrunnable-");
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  // There, and not executable.
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\n", { mode: 0o644 });
  const ran = spawnSync(
    launchCommand[0]!,
    [...launchCommand.slice(1), "claude-code"],
    {
      env: { ...process.env, PATH: bin },
      cwd: root,
      encoding: "utf8",
    },
  );
  expect(ran.status).toBe(126);
  expect(ran.stderr).toContain(
    "cc-candybar launch: could not start Claude Code: claude cannot be run (EACCES)",
  );
});

test("a directory that is not there is said at once, blaming the directory and not the agent", () => {
  const root = testDir("ccb-launch-nodir-");
  const missing = path.join(root, "gone");
  const ran = spawnSync(
    launchCommand[0]!,
    [...launchCommand.slice(1), "claude-code", missing],
    {
      env: { ...process.env, PATH: stubAgent(root) },
      cwd: root,
      encoding: "utf8",
    },
  );
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(
    `cc-candybar launch: could not start Claude Code: working directory does not exist: ${missing}`,
  );
});
