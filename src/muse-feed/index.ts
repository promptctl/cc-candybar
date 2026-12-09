// The Muse feeder: watches Muse's session logs and delivers each live
// session to the daemon as the statusline client would, with the session's
// own tmux pane in the environment, so the daemon sights a Muse session
// exactly where its user is looking at it.
//
// [LAW:effects-at-boundaries] This module is all boundary: file reads, tmux
// questions, client spawns, a clock. What the records mean is parse.ts.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  hookOf,
  musePaneId,
  parseMuseSession,
  translatedTranscript,
  type MuseSessionState,
} from "./parse.js";

const POLL_MS = 1_000;
const HEARTBEAT_MS = 30_000;

export interface MuseFeedOptions {
  readonly sessionsRoot: string;
  // The client entry to deliver through: this same binary, run as the
  // statusline client (stdin carries the payload, stdout is discarded).
  readonly clientEntry: string;
  // A config the deliveries name (`--config` to the client), so a Muse
  // session can be drawn on the pane lane whatever the user's own
  // statusline config selects.
  readonly configPath?: string;
  readonly once?: boolean;
  readonly log: (level: "info" | "warn", message: string) => void;
}

interface Tracked {
  path: string;
  sessionId: string;
  state: MuseSessionState;
  deliveredJson: string;
  deliveredAt: number;
  tmuxEnv: string | undefined; // the TMUX value for the session's pane
  usageWritten: number; // usage entries already in the translated transcript
}

const sessionsRootOf = (env: NodeJS.ProcessEnv): string =>
  path.join(
    env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"),
    "muse",
    "sessions",
  );

function sessionFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // no Muse sessions yet: an empty walk, not a failure
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === "session.jsonl") found.push(full);
      else if (entry.isDirectory() && depth < 4) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

const alive = (pid: number | undefined): boolean => {
  if (pid === undefined) return true; // not yet known: give it the log's word
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The TMUX environment value for a pane: socket,pid,session — the pid and
// session id are tmux's to say, asked at the boundary.
function tmuxEnvFor(
  socketPath: string,
  paneId: string,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(
      "tmux",
      ["-S", socketPath, "display-message", "-p", "-t", paneId, "#{pid}|#{session_id}"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", () => resolve(undefined));
    child.on("close", () => {
      const [pid, session] = out.trim().split("|");
      const sessionNum = session?.replace(/^\$/, "");
      resolve(
        pid !== undefined && sessionNum
          ? `${socketPath},${pid},${sessionNum}`
          : undefined,
      );
    });
  });
}

function deliver(
  entry: string,
  hook: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  log: MuseFeedOptions["log"],
  configPath?: string,
): void {
  const child = spawn(
    process.execPath,
    [
      ...process.execArgv,
      entry,
      ...(configPath !== undefined ? ["--config", configPath] : []),
    ],
    { env, stdio: ["pipe", "pipe", "pipe"] },
  );
  let err = "";
  child.stderr.on("data", (chunk) => (err += chunk));
  child.on("error", (e) => log("warn", `muse-feed: delivery spawn failed: ${e.message}`));
  child.on("close", (code) => {
    if (code !== 0)
      log("warn", `muse-feed: delivery exited ${code}: ${err.trim().slice(0, 200)}`);
  });
  child.stdin.end(JSON.stringify(hook));
}

// Where translated transcripts live: the feeder's own cache, one file per
// Muse session, named by its session id.
const transcriptDirOf = (env: NodeJS.ProcessEnv): string =>
  path.join(
    env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"),
    "cc-candybar",
    "muse-feed",
  );

export async function runMuseFeed(opts: MuseFeedOptions): Promise<void> {
  const transcriptDir = transcriptDirOf(process.env);
  fs.mkdirSync(transcriptDir, { recursive: true });
  const tracked = new Map<string, Tracked>();
  const tick = async (): Promise<void> => {
    for (const file of sessionFiles(opts.sessionsRoot)) {
      const sessionId = path.basename(path.dirname(file));
      let text: string;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const state = parseMuseSession(text.split("\n"));
      const held = tracked.get(sessionId);
      if (!alive(state.pid)) {
        if (held !== undefined) {
          tracked.delete(sessionId);
          opts.log("info", `muse-feed: session ${sessionId} ended; its bar retires with the daemon's sweep`);
        }
        continue;
      }
      // Keep the translated transcript current before delivering, so the
      // daemon's folds read this delivery's usage with the delivery.
      const transcriptPath = path.join(transcriptDir, `${sessionId}.jsonl`);
      if (state.usage.length > 0 && state.usage.length !== held?.usageWritten) {
        fs.writeFileSync(transcriptPath, translatedTranscript(state) + "\n");
      }
      const hook = hookOf(
        state,
        sessionId,
        state.usage.length > 0 ? transcriptPath : "",
      );
      if (hook === null) continue;
      const json = JSON.stringify(hook);
      const now = Date.now();
      if (
        held !== undefined &&
        held.deliveredJson === json &&
        now - held.deliveredAt < HEARTBEAT_MS
      )
        continue;
      // The session's tmux environment: from its recorded pane, refreshed
      // when the pane first appears.
      let tmuxEnv = held?.tmuxEnv;
      const paneId = state.pane ? musePaneId(state.pane.pane) : undefined;
      if (paneId !== undefined && state.pane !== undefined && tmuxEnv === undefined)
        tmuxEnv = await tmuxEnvFor(state.pane.socketPath, paneId);
      const env: NodeJS.ProcessEnv = { ...process.env };
      if (tmuxEnv !== undefined && paneId !== undefined) {
        env.TMUX = tmuxEnv;
        env.TMUX_PANE = paneId;
      } else {
        delete env.TMUX;
        delete env.TMUX_PANE;
      }
      deliver(opts.clientEntry, hook, env, opts.log, opts.configPath);
      tracked.set(sessionId, {
        path: file,
        sessionId,
        state,
        deliveredJson: json,
        deliveredAt: now,
        tmuxEnv,
        usageWritten: state.usage.length,
      });
      if (held === undefined)
        opts.log("info", `muse-feed: sighted Muse session ${sessionId} (${state.name ?? "unnamed"}) in ${state.workspaceRoot ?? state.cwd ?? "?"}`);
    }
  };
  await tick();
  if (opts.once) return;
  setInterval(() => void tick(), POLL_MS);
  // Runs until the pane or terminal that owns it closes.
  await new Promise<void>(() => {});
}

export const museFeedOptions = (
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  clientEntry: string,
  log: MuseFeedOptions["log"],
): MuseFeedOptions => ({
  sessionsRoot:
    args.find((a) => a.startsWith("--sessions-root="))?.slice("--sessions-root=".length) ??
    sessionsRootOf(env),
  configPath:
    args.find((a) => a.startsWith("--config="))?.slice("--config=".length) ??
    (args.indexOf("--config") === -1
      ? undefined
      : args[args.indexOf("--config") + 1]),
  clientEntry,
  once: args.includes("--once"),
  log,
});
