// The Muse feeder: watches Muse's session logs and delivers each live
// session to the daemon as the statusline client would, with the session's
// own tmux pane in the environment, so the daemon sights a Muse session
// exactly where its user is looking at it.
//
// [LAW:effects-at-boundaries] This module is all boundary: file reads, tmux
// questions, client spawns, a clock. What the records mean is parse.ts. The
// machine arrives as the handed World: its host facts name the files, its
// probe answers process life, its launcher spawns, its clock paces.

import fs from "node:fs";
import path from "node:path";

import { CONFIG_ENV } from "../config-hint.js";
import { locations } from "../daemon/paths.js";
import type { Host, World } from "../host.js";
import type {
  FeederDelivery,
  FeederPass,
  FeederStart,
} from "../feeder/types.js";
import {
  hookOf,
  musePaneId,
  parseMuseSession,
  translatedTranscript,
  type MuseHook,
  type MuseSessionState,
} from "./parse.js";

const HEARTBEAT_MS = 30_000;

interface Tracked {
  path: string;
  sessionId: string;
  state: MuseSessionState;
  deliveredJson: string;
  deliveredAt: number;
  tmuxEnv: string | undefined; // the TMUX value for the session's pane
  usageWritten: number; // usage entries already in the translated transcript
}

// A session whose log says it ended or whose process has exited.
const OVER = "over";

// What a log said when it was read, by when it was last written.
interface Reading {
  readonly size: number;
  readonly mtimeMs: number;
  readonly state: MuseSessionState | typeof OVER;
}

// [LAW:one-source-of-truth] Muse's own data directory, under the XDG data
// home by the one rule every location is read by, which holds its sessions;
// its presence says Muse is on this machine (src/install/muse-plugin.ts).
export const museDataDir = (host: Host): string =>
  path.join(locations(host).dataHome, "muse");

const sessionsRootOf = (dataDir: string): string =>
  path.join(dataDir, "sessions");

// Where translated transcripts live: the feeder's own cache, one file per
// Muse session, named by its session id.
const transcriptDirOf = (host: Host): string =>
  path.join(
    host.env.XDG_CACHE_HOME ?? path.join(host.home, ".cache"),
    "cc-candybar",
    "muse-feed",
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

function deliver(
  world: World,
  opts: FeederDelivery,
  // The config its process's start names.
  config: string | null,
  hook: MuseHook,
  tmuxEnv: string | undefined,
  paneId: string | undefined,
): void {
  void world.launcher
    .launch({
      ...opts.launchContext,
      // [LAW:one-source-of-truth] The client runs in the session's own
      // directory, as Claude Code's client runs in Claude Code's: the
      // daemon reads the session's directory, and its git, from the client.
      cwd: hook.cwd,
      bin: opts.clientBin,
      args: [...opts.clientPreArgs, opts.clientEntry],
      envOverlay: {
        [CONFIG_ENV]: config,
        ...(tmuxEnv !== undefined && paneId !== undefined
          ? { TMUX: tmuxEnv, TMUX_PANE: paneId }
          : { TMUX: null, TMUX_PANE: null }),
      },
      stdinInput: JSON.stringify(hook),
      category: "muse-feed.client",
    })
    .then(
      (result) => {
        if (!result.ok)
          opts.log(
            "warn",
            `muse-feed: delivery failed (${result.reason}): ${result.stderr.trim().slice(0, 200)}`,
          );
      },
      (error: unknown) =>
        opts.log(
          "warn",
          `muse-feed: delivery spawn failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
}

// The error `fs` threw, unless it says the file is gone, which a log removed
// since it was listed is.
const gone = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

// One pass over the session logs under each start's data directory, for the
// feeder's hold (src/feeder/hold.ts): delivers each live session whose
// process a start names, under the config that start names.
export function museFeedPass(world: World, opts: FeederDelivery): FeederPass {
  const transcriptDir = transcriptDirOf(world.host);
  fs.mkdirSync(transcriptDir, { recursive: true });
  const tracked = new Map<string, Tracked>();
  // Each unread usage the log has said, by its session and its reason, which
  // names its completion.
  const unreadSaid = new Set<string>();
  // [LAW:no-silent-failure] What failed for one session's log, said once: it
  // stops the delivery of no other session.
  const failedSaid = new Set<string>();
  // Each session whose process no start names, said once.
  const unstartedSaid = new Set<string>();
  // [LAW:carrying-cost] What each log under the roots said when it was last
  // read, by its size and the time it was last written: a log unchanged
  // since says nothing new, so it is not read again. A session found over
  // keeps only that it is, so the history under a root costs neither a
  // read per tick nor its parse held for the feeder's life. Each tick keeps
  // only the logs it found.
  let readings = new Map<string, Reading>();

  // What the log at `file` says now, having delivered it if it is live and
  // its process's start names it; null once the log is gone.
  const look = async (
    file: string,
    startOf: ReadonlyMap<number, FeederStart>,
  ): Promise<Reading | null> => {
    const sessionId = path.basename(path.dirname(file));
    let written: Pick<Reading, "size" | "mtimeMs">;
    try {
      const { size, mtimeMs } = fs.statSync(file);
      written = { size, mtimeMs };
    } catch (error) {
      if (gone(error)) return null;
      throw error;
    }
    const known = readings.get(file);
    // What the log said when it was last read, if it is unwritten since.
    const kept =
      known?.size === written.size && known.mtimeMs === written.mtimeMs
        ? known.state
        : undefined;
    if (kept === OVER) return { ...written, state: OVER };
    let state: MuseSessionState;
    if (kept !== undefined) state = kept;
    else {
      let text: string;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch (error) {
        if (gone(error)) return null;
        throw error;
      }
      state = parseMuseSession(text.split("\n"));
    }
    const held = tracked.get(sessionId);
    // A session is relayed while it is the one its process is in: not once
    // its log says it ended (its process may run on in the next session,
    // whose reports must be the only ones naming it), nor once its process
    // has exited.
    const over = state.ended
      ? "its log says it ended"
      : state.pid !== undefined && !world.probe.alive(state.pid)
        ? `its process ${state.pid} has exited`
        : null;
    if (over !== null) {
      if (held !== undefined) {
        tracked.delete(sessionId);
        opts.log(
          "info",
          `muse-feed: session ${sessionId} ended (${over}); its bar retires with the daemon's sweep`,
        );
      }
      return { ...written, state: OVER };
    }
    const reading = { ...written, state };
    // [LAW:one-source-of-truth] A session is relayed under its process's
    // start: until its log names its process, there is no start to read
    // its config from.
    if (state.pid === undefined) return reading;
    const start = startOf.get(state.pid);
    if (start === undefined) {
      if (!unstartedSaid.has(sessionId)) {
        unstartedSaid.add(sessionId);
        opts.log(
          "info",
          `muse-feed: session ${sessionId} is not relayed: its process ${state.pid} is none the feeder was started for`,
        );
      }
      return reading;
    }
    // [LAW:no-silent-failure] A completion whose usage could not be read is
    // missing from the bar's counts, and the log says why, once.
    for (const reason of state.unreadUsage) {
      const said = `${sessionId}: ${reason}`;
      if (unreadSaid.has(said)) continue;
      unreadSaid.add(said);
      opts.log(
        "warn",
        `muse-feed: session ${said}; its tokens are not counted`,
      );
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
    if (hook === null) return reading;
    const json = JSON.stringify(hook);
    const now = world.clock.now();
    if (
      held !== undefined &&
      held.deliveredJson === json &&
      now - held.deliveredAt < HEARTBEAT_MS
    )
      return reading;
    // The session's tmux environment: from its recorded pane, refreshed
    // when the pane first appears.
    let tmuxEnv = held?.tmuxEnv;
    const paneId = state.pane ? musePaneId(state.pane.pane) : undefined;
    if (
      paneId !== undefined &&
      state.pane !== undefined &&
      tmuxEnv === undefined
    )
      tmuxEnv = await opts.tmuxEnvForPane(state.pane.socketPath, paneId);
    deliver(world, opts, start.config, hook, tmuxEnv, paneId);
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
      opts.log(
        "info",
        `muse-feed: sighted Muse session ${sessionId} (${state.name ?? "unnamed"}) in ${state.workspaceRoot ?? state.cwd ?? "?"}`,
      );
    return reading;
  };

  return async (starts) => {
    const startOf = new Map(starts.map((start) => [start.pid, start]));
    const read = new Map<string, Reading>();
    for (const root of new Set(
      starts.map((start) => sessionsRootOf(start.dataDir)),
    ))
      for (const file of sessionFiles(root))
        try {
          const reading = await look(file, startOf);
          if (reading !== null) read.set(file, reading);
        } catch (error) {
          const said = `${file}: ${error instanceof Error ? error.message : String(error)}`;
          if (failedSaid.has(said)) continue;
          failedSaid.add(said);
          opts.log("warn", `muse-feed: session log ${said}`);
        }
    readings = read;
  };
}
