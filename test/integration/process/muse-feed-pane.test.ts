// [LAW:verifiable-goals] A Muse session in a tmux pane gets the candybar
// bar over that pane with no feeder started by hand: a start for its process,
// made from an environment as bare as Muse gives its hooks, runs the feeder
// in install's recorded environment; the feeder sights the session from its
// log, the daemon confirms the pane by the session's own process, and the
// bar pane is split for it.

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { logLines } from "../../../scripts/lib/daemon/log";
import { atTestEnd, eventually, testDir } from "../../helpers/test-end";
import { museRecord as line } from "../../helpers/muse-log";
import { MUSE_AGENT_DEF } from "../../../src/agents/muse";
import type { ShippedFeeder } from "../../../src/agents/types";
import { hostBundlePath } from "../../../src/daemon/paths";
import { hostBundleRecordText } from "../../../src/daemon/host-bundle";
import {
  feederPlace,
  readLease,
  recordedEnvironment,
  recordText,
} from "../../../src/feeder/place";

const run = promisify(execFile);
const TMUX_SERVER = `ccbmuse${process.pid}`;

const tmux = (...args: string[]) =>
  run("tmux", ["-L", TMUX_SERVER, ...args]).then((r) => r.stdout.trim());

test("a Muse session's bar pane opens over its tmux pane", async () => {
  const root = testDir("ccb-muse-feed-");
  const daemonEnv = prepareIsolatedDaemonEnv("ccb-muse-feed-");
  // From the built bundle, as production runs it: the bar pane the daemon
  // opens is spawned from the same entry (scripts/lib/daemon/process.ts).
  const { daemonAt } = await import("../../../scripts/lib/daemon/process");
  const daemon = await spawnDaemonWithEnv(
    daemonEnv.env,
    daemonAt(path.join(process.cwd(), "dist", "index.mjs")),
  );
  expect(daemon.sockPath).toBeTruthy();

  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  // The person's own config, where a session nobody launched finds it.
  const configDir = path.join(daemonEnv.env.XDG_CONFIG_HOME!, "cc-candybar");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, "config.json5"),
    '{ globals: { renderer: "tmux" } }\n',
  );

  await tmux("kill-server").catch(() => {});
  atTestEnd("the proof tmux server", async () => {
    await tmux("kill-server").catch(() => {});
  });
  await tmux("new-session", "-d", "-s", "proof", "-x", "100", "-y", "30", "-c", workspace);
  // A client on the session, so its window is shown: the bar paints only
  // for panes a person could see, and a detached test session is offscreen.
  const client = spawn("tmux", ["-L", TMUX_SERVER, "-C", "attach-session", "-t", "proof"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  atTestEnd("the proof tmux client", async () => {
    client.kill("SIGKILL");
  });
  await tmux("send-keys", "-t", "proof", "exec sleep 600", "Enter");
  const paneId = await tmux("list-panes", "-t", "proof", "-F", "#{pane_id}");
  const panePid = Number(
    await tmux("display-message", "-p", "-t", paneId, "#{pane_pid}"),
  );
  const socketPath = await tmux("display-message", "-p", "#{socket_path}");
  const sessionId = await tmux("display-message", "-p", "-t", paneId, "#{session_id}");
  const windowId = await tmux("display-message", "-p", "-t", paneId, "#{window_id}");

  const museId = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
  const logDir = path.join(root, "sessions", "2026", "12", "09", museId);
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(
    path.join(logDir, "session.jsonl"),
    [
      line("runtime.session.metadata", {
        kind: "metadata",
        record: { workspace_root: workspace },
      }),
      line("runtime.session.route_facts", {
        kind: "route_facts",
        record: {
          cwd: workspace,
          pid: panePid,
          tmux_pane: `${sessionId}:${windowId}.${paneId}`,
          tmux_socket_path: socketPath,
        },
      }),
      line("run.model.configured", {
        kind: "run_model",
        record: { model_id: "muse-wonder-1.0", display_label: "Wonder 1.0" },
      }),
      line("session.name.changed", {
        new_name: "proof-muse",
        session_id: museId,
      }),
    ].join("\n") + "\n",
  );

  // What install leaves: its environment recorded in the feeder's place,
  // and the bundle it installed, which the feeder runs as a cold start does.
  const bundle = path.join(process.cwd(), "dist", "index.mjs");
  const place = feederPlace(
    (MUSE_AGENT_DEF.client as { shipped: ShippedFeeder }).shipped.placeOf(root),
  );
  fs.mkdirSync(place.dir, { recursive: true });
  fs.writeFileSync(place.record, recordText(recordedEnvironment(daemonEnv.env)));
  const installed = { env: daemonEnv.env, home: os.homedir(), tmp: os.tmpdir() };
  fs.mkdirSync(path.dirname(hostBundlePath(installed)), { recursive: true });
  fs.writeFileSync(hostBundlePath(installed), hostBundleRecordText(bundle));
  atTestEnd("the muse feeder", async () => {
    const lease = readLease(place);
    if (lease.kind === "named") {
      try {
        process.kill(lease.feeder.pid, "SIGKILL");
      } catch {
        // Already gone: it ends once the session's process does.
      }
    }
  });

  // The start Muse's hook makes, through the installed bundle, in what Muse
  // lets a hook see: no XDG location and no CC_CANDYBAR_*.
  const hookEnv = Object.fromEntries(
    ["HOME", "PATH", "USER", "SHELL", "TMPDIR", "LANG", "TERM"].flatMap(
      (name) => (process.env[name] ? [[name, process.env[name]!]] : []),
    ),
  );
  const fed = await run(
    process.execPath,
    [
      bundle,
      "feed",
      "muse",
      "--for",
      String(panePid),
      "--place",
      place.dir,
    ],
    { env: hookEnv },
  );
  expect(fed.stderr).toBe("");
  const feederSaid = () =>
    fs.existsSync(place.log) ? fs.readFileSync(place.log, "utf8") : "";

  // The bar pane is the one running node; the daemon also splits short-lived
  // bridge panes (nc) beside it, which are not the bar. A pane just split
  // runs its shell until node takes over, so the wait is for node itself.
  const paneRows = async () =>
    (await tmux("list-panes", "-t", "proof", "-F", "#{pane_id} #{pane_current_command}"))
      .split("\n")
      .filter(Boolean)
      .map((row) => row.split(" "));
  // The daemon's last lines that `keep` picks, for a wait that never held.
  const daemonSaid = (keep: (line: string) => boolean, count: number) =>
    logLines(daemonEnv.env).filter(keep).slice(-count).join("\n");
  let panes: string[][] = [];
  let barPane = "";
  await eventually(
    async () => {
      panes = await paneRows();
      barPane = panes.find(([id, command]) => id !== paneId && command === "node")?.[0] ?? "";
      return barPane !== "";
    },
    () =>
      `the bar pane to run node; the panes were ${JSON.stringify(panes)}; feeder said: ${feederSaid().slice(-600)}; daemon said:\n${daemonSaid(() => true, 40)}`,
  );

  // [LAW:no-ambient-temporal-coupling] An attached terminal can finish
  // typing before the next capture. Check the delivered decisions so a
  // direct first paint cannot satisfy the settled-text assertion alone.
  const paneEvents = () =>
    logLines(daemonEnv.env)
      .filter((line) => line.includes("terminal startup ") && line.includes("lane=pane "))
      .map((line) => line.split(" ").at(-1))
      .filter((event) => event === "started" || event === "settled");
  let shown = "";
  await eventually(
    async () => {
      shown = await tmux("capture-pane", "-p", "-t", barPane);
      return shown.includes("Wonder") && paneEvents().includes("settled");
    },
    () =>
      `the bar to draw the Muse session's model; the bar pane showed ${JSON.stringify(shown.slice(0, 400))}; daemon said:\n${daemonSaid((line) => /feed|pane|enroll|split/i.test(line), 10)}`,
  );
  expect(paneEvents()).toEqual(["started", "settled"]);
}, 120_000);
