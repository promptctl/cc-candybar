// [LAW:verifiable-goals] `cc-candybar launch` on a real terminal: the agent
// has the terminal as if started alone (what is typed reaches it, and it
// reads the pane's size), its bar pane opens before it reports anything, and
// the moment it exits the bar pane closes and the launch exits with its
// status. A program that is not there, one that cannot run, and a directory
// that is not there each say why at once, with a shell's status.

import { execFile, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { atTestEnd, testDir } from "../../helpers/test-end";

const run = promisify(execFile);
const TMUX_SERVER = `ccblaunch${process.pid}`;

const tmux = (...args: string[]) =>
  run("tmux", ["-L", TMUX_SERVER, ...args]).then((r) => r.stdout.trim());

const until = async (
  what: string,
  check: () => Promise<boolean>,
  timeoutMs = 75_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${what}`);
};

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

// A `claude` that answers each typed line with the line and the terminal's
// size, until it is interrupted.
function stubAgent(root: string): string {
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const claude = path.join(bin, "claude");
  fs.writeFileSync(
    claude,
    '#!/bin/sh\nwhile read line; do echo "got:$line size:$(stty size)"; done\n',
  );
  fs.chmodSync(claude, 0o755);
  return bin;
}

test("a launched agent has the terminal, its bar pane opens at once, and both end together", async () => {
  const root = testDir("ccb-launch-");
  const daemonEnv = prepareIsolatedDaemonEnv("ccb-launch-");
  const { daemonAt } = await import("../../../scripts/lib/daemon/process");
  await spawnDaemonWithEnv(
    daemonEnv.env,
    daemonAt(path.join(process.cwd(), "dist", "index.mjs")),
  );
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
  const paneId = await tmux("list-panes", "-t", "proof", "-F", "#{pane_id}");
  const quoted = launchCommand.map((word) => `'${word}'`).join(" ");
  // The stub first on the PATH the command runs with, since the pane's shell
  // builds its own PATH as it starts and would find a real Claude Code.
  await tmux(
    "send-keys",
    "-t",
    paneId,
    `PATH='${stubs}':"$PATH" ${quoted} claude-code; echo exit=$?`,
    "Enter",
  );

  const panes = async () =>
    (await tmux("list-panes", "-t", "proof", "-F", "#{pane_id}")).split("\n").filter(Boolean);
  const daemonLog = () => {
    const logPath = path.join(daemonEnv.stateDir, "daemon.log");
    return fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  };
  const explained = (e: Error) =>
    new Error(`${e.message}; daemon said:\n${daemonLog().split("\n").slice(-30).join("\n")}`);

  // No statusline report is ever sent: the stub agent has none.
  await until("the bar pane to open", async () => (await panes()).length === 2).catch(
    (e: Error) => {
      throw explained(e);
    },
  );
  expect(daemonLog()).toMatch(/session launched sid=\S+ agent=claude-code/);

  await tmux("send-keys", "-t", paneId, "hello", "Enter");
  const [rows, cols] = (await tmux("display-message", "-p", "-t", paneId, "#{pane_height} #{pane_width}")).split(" ");
  await until("the agent to answer what was typed", async () =>
    (await tmux("capture-pane", "-p", "-t", paneId)).includes(`got:hello size:${rows} ${cols}`),
  ).catch(async (e: Error) => {
    throw new Error(
      `${e.message}; the pane shows: ${JSON.stringify(await tmux("capture-pane", "-p", "-t", paneId))}`,
    );
  });

  await tmux("send-keys", "-t", paneId, "C-c");
  await until("the launch to exit with the interrupted agent's status", async () =>
    (await tmux("capture-pane", "-p", "-t", paneId)).includes("exit=130"),
  );
  await until("the bar pane to close", async () => (await panes()).length === 1).catch(
    (e: Error) => {
      throw explained(e);
    },
  );
  expect(daemonLog()).toMatch(/launch ended agent=claude-code/);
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
