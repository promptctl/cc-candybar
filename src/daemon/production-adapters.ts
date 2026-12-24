import { WatcherRegistry, systemWatchDirectory } from "./cache/watchers";
// The real adapters a daemon is built with: the one module that names them.
// [LAW:single-enforcer] A process, a test's worker and the page in site/ each
// build their daemon over these or over fakes of them, and `createDaemon` names
// none (eslint.config.mjs lets only this file construct each).

import { userInfo } from "node:os";
import { SESSION_BOOK_FILE } from "./session-book.js";
import { openRecordingFile } from "./recording-file.js";
import { SessionFile } from "./session-state-file.js";
import { SessionDirs } from "./session-dirs.js";
import type { DaemonLogger } from "../utils/logger.js";
import fs from "node:fs";
import path from "node:path";
import { productionClaudeInputEdge } from "../claude-input/edge.js";
import type { Kernel } from "../proc/kernel.js";
import { systemLauncher } from "../proc/system-launcher";
import type { Timekeeper } from "../time";
import type { DaemonAdapters } from "./daemon.js";
import { fileStorage } from "./file-storage";
import { productionTmuxServerObserver } from "./tmux-server-observer.js";
import { machineSourceEdges } from "./tmux-source-edge.js";
import { claudeProcessStart } from "./claude-process.js";
import { productionBarPaneEdge } from "./lane-edge.js";
import { linkKeyFile, linkKeyFromFile } from "./link-key.js";
import { realLimitsDeps } from "./limits";
import type { DaemonLog } from "./log";
import type { DaemonPaths } from "./paths";
import { asyncCheckoutFiles } from "../utils/git-root.js";
import { writeConfigFile } from "./file-rewrites.js";
import { GIT_BOUND, FORGE_BOUND } from "./cache/git-service.js";
import { nativeCheckout } from "./cache/native-checkout.js";
import { githubLookup } from "./cache/github.js";
import { fetchPricing } from "./cache/pricing-fetch";

// [LAW:effects-at-boundaries] Every real adapter, over the paths and the log it
// is given, so a daemon built over a temporary directory touches nothing else.
// `machine` is the clock the machine's side runs on: real children, real files
// and the log's blocking wait live in real time, whatever clock the daemon
// itself is held on.
export function productionAdapters(
  paths: DaemonPaths,
  daemonLog: DaemonLog,
  machine: Timekeeper,
  kernel?: Kernel,
): DaemonAdapters {
  let accountHome: string | undefined;
  // [LAW:single-enforcer] One holder of the root of session directories,
  // whichever stores keep files there: the session stores and the session
  // book's, so one bound removes a session's directory whole.
  let held: SessionDirs | undefined;
  const dirs = (log: DaemonLogger): SessionDirs =>
    (held ??= new SessionDirs(paths.sessions, machine, log));
  return {
    watchers: (owner) =>
      new WatcherRegistry({ ...owner, watchDirectory: systemWatchDirectory }),
    openRecording: openRecordingFile,
    accountHome: () => (accountHome ??= userInfo().homedir),
    daemonLog,
    launcher: (own) => systemLauncher(own, machine),
    sessionStorage: (log) => fileStorage(log, machine, dirs(log)),
    claudeProcessStart: (recordDir, pid) =>
      claudeProcessStart(recordDir, pid, daemonLog.log),
    sessionBook: (log) =>
      new SessionFile(
        SESSION_BOOK_FILE.name,
        dirs(log).file(SESSION_BOOK_FILE),
        machine,
        500,
        log,
      ),
    linkKey: linkKeyFromFile(linkKeyFile(paths.state), daemonLog.log),
    claudeInput: productionClaudeInputEdge,
    barPaneEdge: productionBarPaneEdge,
    tmuxObserver: productionTmuxServerObserver,
    tmuxSourceEdges: (launcher) => machineSourceEdges(launcher, kernel),
    repositoryReads: (launcher, host, closing) => ({
      checkout:
        kernel?.checkout &&
        nativeCheckout(kernel.checkout, machine, GIT_BOUND, closing),
      github:
        kernel?.checkout &&
        githubLookup({
          account: () => {
            const config =
              host.env.GH_CONFIG_DIR ||
              path.join(
                host.env.XDG_CONFIG_HOME || path.join(host.home, ".config"),
                "gh",
              );
            const file = fs.statSync(path.join(config, "hosts.yml"), {
              throwIfNoEntry: false,
            });
            return file ? `${file.ino}:${file.mtimeMs}:${file.size}` : "absent";
          },
          launcher,
          env: host.env,
          clock: machine,
          closing,
          bound: FORGE_BOUND,
          request: fetch,
        }),
    }),
    nativeWindowSupported: process.platform === "darwin",
    terminalOf: kernel?.tty,
    limits: ({ startedAtMs, exit, launcher, log }) =>
      realLimitsDeps(startedAtMs, exit, {
        footprint: kernel?.footprint,
        services: kernel?.services,
        launcher,
        log,
        clock: machine,
        snapshotDir: paths.state,
        writeLogNow: () => daemonLog.writeNow(),
      }),
    // [LAW:one-type-per-behavior] In this process: the daemon process's entry
    // (server.ts) runs it in a process of its own.
    rendererEntryOf: (reported) => {
      const entry = fs.realpathSync.native(reported);
      if (!fs.statSync(entry).isFile()) throw new Error("not a file");
      return entry;
    },
    stat: fs.statSync,
    checkoutFiles: asyncCheckoutFiles,
    // [LAW:effects-at-boundaries] Older Node runtimes and the page lack a
    // calling-thread clock. Process CPU would include unrelated worker jobs.
    threadCpuMs: () => {
      if (
        !("threadCpuUsage" in process) ||
        typeof process.threadCpuUsage !== "function"
      )
        return null;
      const usage = process.threadCpuUsage();
      return (usage.user + usage.system) / 1_000;
    },
    writeConfigFile,
    fetchPricing: fetchPricing(machine),
  };
}
