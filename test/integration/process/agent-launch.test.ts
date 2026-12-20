// [LAW:verifiable-goals] `cc-candybar launch` on a real terminal: the agent
// has the terminal as if started alone (what is typed reaches it, and it
// reads the pane's size), its bar pane opens before it reports anything, and
// the moment it exits the bar pane closes and the launch exits with its
// status. Agents launched side by side, each in its own window as the ▶
// buttons open them, each live their own life: one exiting closes its own
// bar pane and no other. A program that is not there, one that cannot run,
// and a directory that is not there each say why at once, with a shell's
// status.

import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { STARTABLE_AGENTS } from "../../../src/agents/registry";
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

// [LAW:one-source-of-truth] A stub for the program of every agent candybar
// can start, named as its definition names it, that answers each typed line
// with the line and the terminal's size until it is interrupted.
function stubAgent(root: string): string {
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  for (const { launchable } of STARTABLE_AGENTS) {
    const agent = path.join(bin, launchable.launch.program);
    fs.writeFileSync(
      agent,
      '#!/bin/sh\nwhile read line; do echo "got:$line size:$(stty size)"; done\n',
    );
    fs.chmodSync(agent, 0o755);
  }
  return bin;
}

// The panes of the window `paneId` is in, in order.
const windowOf = async (paneId: string): Promise<string[]> =>
  (await tmux("list-panes", "-t", paneId, "-F", "#{pane_id}"))
    .split("\n")
    .filter(Boolean)
    .sort();

// A private tmux server's one session over an isolated daemon of the built
// bundle, whose bar draws as a tmux pane beside each launched agent, shown
// to a client.
async function proofSession() {
  const root = testDir("ccb-launch-");
  const daemonEnv = prepareIsolatedDaemonEnv("ccb-launch-");
  const { daemonAt } = await import("../../../scripts/lib/daemon/process");
  await spawnDaemonWithEnv(
    daemonEnv.env,
    daemonAt(path.join(process.cwd(), "dist", "index.mjs")),
  );
  const logPath = path.join(daemonEnv.stateDir, "daemon.log");
  const daemonLog = () =>
    fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  // [LAW:nothing-unseen] Whatever wait fails, the failure says what the
  // daemon logged meanwhile.
  quotedInFailure(`what the daemon logged to ${logPath}`, {
    mark: () => daemonLog().split("\n").length - 1,
    since: (mark) => daemonLog().split("\n").slice(mark),
  });
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const configPath = path.join(root, "config.json5");
  fs.writeFileSync(configPath, '{ globals: { renderer: "tmux" } }\n');
  const stubs = stubAgent(root);
  const env = { ...daemonEnv.env, CC_CANDYBAR_CONFIG: configPath };

  // The private server's one session: its end is the server's.
  await tmux("kill-session", "-t", "proof").catch(() => {});
  atTestEnd("the proof tmux server", async () => {
    await tmux("kill-session", "-t", "proof").catch(() => {});
  });
  // The server's environment is the pane's: the isolated daemon's.
  await run(
    "tmux",
    ["-L", TMUX_SERVER, "new-session", "-d", "-s", "proof", "-x", "100", "-y", "30", "-c", workspace],
    { env },
  );
  // A client on the session, so its window is shown: the bar paints only
  // for panes a person could see.
  const client = spawn("tmux", ["-L", TMUX_SERVER, "-C", "attach-session", "-t", "proof"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  atTestEnd("the proof tmux client", async () => {
    client.kill("SIGKILL");
  });
  const quoted = launchCommand.map((word) => `'${word}'`).join(" ");
  return {
    firstPane: await tmux("list-panes", "-t", "proof", "-F", "#{pane_id}"),
    // A window of its own, as a ▶ button opens one, which becomes the one
    // the client shows.
    newWindow: () =>
      tmux("new-window", "-t", "proof", "-c", workspace, "-P", "-F", "#{pane_id}"),
    // The stub first on the PATH the command runs with, since the pane's
    // shell builds its own PATH as it starts and would find a real agent.
    launchIn: (paneId: string, agent: string) =>
      tmux(
        "send-keys",
        "-t",
        paneId,
        `PATH='${stubs}':"$PATH" ${quoted} ${agent}; echo exit=$?`,
        "Enter",
      ),
    daemonLog,
  };
}

// The bar pane the launch in `paneId` opened beside it, once it has.
async function barBeside(paneId: string): Promise<string> {
  let panes: string[] = [];
  await eventually(
    async () => (panes = await windowOf(paneId)).length === 2,
    () => `the bar pane to open beside ${paneId}; its window holds ${panes.join(" ")}`,
  );
  return panes.find((pane) => pane !== paneId)!;
}

// Whether the agent in `paneId` answers what is typed to it, as the stub
// does while it runs.
async function answers(paneId: string, line: string): Promise<void> {
  await tmux("send-keys", "-t", paneId, line, "Enter");
  const [rows, cols] = (await tmux("display-message", "-p", "-t", paneId, "#{pane_height} #{pane_width}")).split(" ");
  let shown = "";
  await eventually(
    async () =>
      (shown = await tmux("capture-pane", "-p", "-t", paneId)).includes(`got:${line} size:${rows} ${cols}`),
    () => `the agent in ${paneId} to answer what was typed; the pane shows: ${JSON.stringify(shown)}`,
  );
}

// The agent in `paneId` interrupted, its launch exited with a shell's
// status, and its window left holding only the pane it was launched from.
async function interrupted(paneId: string): Promise<void> {
  await tmux("send-keys", "-t", paneId, "C-c");
  await eventually(
    async () => (await tmux("capture-pane", "-p", "-t", paneId)).includes("exit=130"),
    `the launch in ${paneId} to exit with 130`,
  );
  let panes: string[] = [];
  await eventually(
    async () => (panes = await windowOf(paneId)).join(" ") === paneId,
    () => `the bar pane beside ${paneId} to close; its window holds ${panes.join(" ")}`,
  );
}

test("agents launched side by side each have the terminal and a bar pane of their own, and each exit closes only its own", async () => {
  const proof = await proofSession();
  // No statusline report is ever sent: the stub agents have none.
  const claude = proof.firstPane;
  await proof.launchIn(claude, "claude-code");
  const claudeBar = await barBeside(claude);
  expect(proof.daemonLog()).toMatch(/session launched sid=\S+ agent=claude-code/);
  await answers(claude, "hello");

  const agy = await proof.newWindow();
  await proof.launchIn(agy, "antigravity");
  const agyBar = await barBeside(agy);
  expect(proof.daemonLog()).toMatch(/session launched sid=\S+ agent=antigravity/);
  expect(await windowOf(claude)).toEqual([claude, claudeBar].sort());

  await interrupted(claude);
  expect(proof.daemonLog()).toMatch(/launch ended agent=claude-code/);
  // The other agent runs on, its own bar pane still beside it.
  await answers(agy, "still-here");
  expect(await windowOf(agy)).toEqual([agy, agyBar].sort());

  await interrupted(agy);
  expect(proof.daemonLog()).toMatch(/launch ended agent=antigravity/);
}, 120_000);

test("an agent that is not there is said at once, with a shell's status", () => {
  const root = testDir("ccb-launch-missing-");
  const empty = path.join(root, "bin");
  fs.mkdirSync(empty);
  const ran = spawnSync(launchCommand[0]!, [...launchCommand.slice(1), "claude-code"], {
    env: { ...process.env, PATH: empty },
    cwd: root,
    encoding: "utf8",
  });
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
  const ran = spawnSync(launchCommand[0]!, [...launchCommand.slice(1), "claude-code"], {
    env: { ...process.env, PATH: bin },
    cwd: root,
    encoding: "utf8",
  });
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
    { env: { ...process.env, PATH: stubAgent(root) }, cwd: root, encoding: "utf8" },
  );
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(
    `cc-candybar launch: could not start Claude Code: working directory does not exist: ${missing}`,
  );
});
