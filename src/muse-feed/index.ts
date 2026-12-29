// The Muse feeder's pass: reads Muse's session logs and delivers each live
// session of a process it was started for to the daemon, as the statusline
// client would, with the session's own tmux pane in the environment, so the
// daemon sights a Muse session exactly where its user is looking at it.
// Its life (when it runs, for which processes, and when it ends) is the
// shipped feeder's (src/feeder/hold.ts).
//
// [LAW:effects-at-boundaries] This module is all boundary: file reads, tmux
// questions, client spawns, a clock. What the records mean is parse.ts. The
// machine arrives as the handed World: its probe answers process life, its
// launcher spawns, its clock stamps.

import fs from "node:fs";
import path from "node:path";
import type { World } from "../host.js";
import type { LaunchContext } from "../proc/launcher.js";
import type { FeederRun } from "../feeder/hold.js";
import type { Named } from "../feeder/place.js";
import { standingFailures } from "../feeder/standing.js";
import { startTimeMs } from "../proc/process-fingerprint.js";
import { publishByRename } from "../utils/atomic-write.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import {
  hookOf,
  musePaneId,
  parseMuseSession,
  translatedTranscript,
  type MuseHook,
  type MuseSessionState,
} from "./parse.js";

const HEARTBEAT_MS = 30_000;

export interface MuseFeedOptions {
  // Muse's data directory, whose `sessions` hold its logs.
  readonly dataDir: string;
  // Where the feeder writes its translated transcripts: its place's.
  readonly transcripts: string;
  // The client entry to deliver through: this same binary, run as the
  // statusline client (stdin carries the payload, stdout is discarded).
  readonly clientEntry: string;
  // The interpreter and its leading arguments for that entry, named by the
  // process main: a bundled run is plain node, a checkout run carries its
  // loader flags.
  readonly clientBin: string;
  readonly clientPreArgs: readonly string[];
  // The TMUX environment value for a session's pane, asked of the tmux
  // server at its socket by the process main: a Muse log names the pane
  // and socket but no server, so the feeder holds no tmux hint of its own
  // to address the pane with.
  readonly tmuxEnvForPane: (
    socketPath: string,
    paneId: string,
  ) => Promise<string | undefined>;
  // The launch context deliveries spawn under: the feeder's own, which is
  // install's recorded environment and holds no session's facts. A launched
  // session's own environment reaches the daemon from its launch; any other
  // session's is this one. Each delivery runs in its session's own directory.
  readonly launchContext: LaunchContext;
  readonly log: (level: "info" | "warn", message: string) => void;
}

interface Tracked {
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

// Every session log under the root, and each directory that could not be
// read. Only a directory that is not there is no failure: no sessions yet.
function sessionFiles(root: string): {
  readonly files: readonly string[];
  readonly unreadable: readonly string[];
} {
  const files: string[] = [];
  const unreadable: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        unreadable.push(`${dir}: ${(error as Error).message}`);
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === "session.jsonl") files.push(full);
      else if (entry.isDirectory() && depth < 4) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return { files, unreadable };
}

// A session log as it reads now, or null once it is gone.
function parsedLog(file: string): MuseSessionState | null {
  const text = readTextIfPresent(file);
  return text === null ? null : parseMuseSession(text.split("\n"));
}

export function museFeed(world: World, opts: MuseFeedOptions): FeederRun {
  const sessionsRoot = path.join(opts.dataDir, "sessions");
  const tracked = new Map<string, Tracked>();
  // [LAW:nothing-unseen] A state a session moves on from (no process named
  // yet, no start for it, usage it cannot count), said when first seen.
  const said = new Set<string>();
  const sayOnce = (level: "info" | "warn", message: string): void => {
    if (said.has(message)) return;
    said.add(message);
    opts.log(level, message);
  };
  // Deliveries begun and not yet settled, which standing down awaits.
  const inFlight = new Set<Promise<void>>();
  // [LAW:nothing-unseen] What fails from pass to pass (a session's
  // deliveries, a log's read, the walk of the sessions directory), said when
  // it starts or changes and when it ends: a daemon that stays down costs a
  // session one line, not one a delivery.
  const failures = standingFailures(opts.log);
  const delivered = (sessionId: string, failure: string | null): void =>
    failure === null
      ? failures.ok(
          `delivery ${sessionId}`,
          `muse-feed: session ${sessionId}: deliveries succeed again`,
        )
      : failures.failed(
          `delivery ${sessionId}`,
          failure,
          `muse-feed: session ${sessionId}: ${failure}`,
        );
  // [LAW:carrying-cost] What each log under the root said when it was last
  // read, by its size and the time it was last written: a log unchanged
  // since says nothing new, so it is not read again. A session found over
  // keeps only that it is, so the history under the root costs neither a
  // read per pass nor its parse held for the feeder's life. Each pass keeps
  // only the logs it found.
  let readings = new Map<string, Reading>();

  const deliver = (
    sessionId: string,
    hook: MuseHook,
    tmuxEnv: string | undefined,
    paneId: string | undefined,
  ): void => {
    const delivery = world.launcher
      .launch({
        ...opts.launchContext,
        // [LAW:one-source-of-truth] The client runs in the session's own
        // directory, as Claude Code's client runs in Claude Code's: the
        // daemon reads the session's directory, and its git, from the client.
        cwd: hook.cwd,
        bin: opts.clientBin,
        args: [...opts.clientPreArgs, opts.clientEntry],
        envOverlay:
          tmuxEnv !== undefined && paneId !== undefined
            ? { TMUX: tmuxEnv, TMUX_PANE: paneId }
            : { TMUX: null, TMUX_PANE: null },
        stdinInput: JSON.stringify(hook),
        category: "muse-feed.client",
      })
      .then(
        (result) =>
          delivered(
            sessionId,
            result.ok
              ? null
              : `delivery failed (${result.reason}): ${result.stderr.trim().slice(0, 200)}`,
          ),
        (error: unknown) =>
          delivered(
            sessionId,
            `delivery spawn failed: ${error instanceof Error ? error.message : String(error)}`,
          ),
      )
      .finally(() => inFlight.delete(delivery));
    inFlight.add(delivery);
  };

  // One session's log, read and relayed if its process is one of `running`:
  // each started process's pid, and the moment it began, or null for a start
  // time that cannot be read.
  const relay = async (
    file: string,
    running: ReadonlyMap<number, number | null>,
    read: Map<string, Reading>,
  ): Promise<void> => {
    const sessionId = path.basename(path.dirname(file));
    let written: Pick<Reading, "size" | "mtimeMs">;
    try {
      const { size, mtimeMs } = fs.statSync(file);
      written = { size, mtimeMs };
    } catch (error) {
      // Removed since it was listed: no session to relay. Any other failure
      // is the pass's to say.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const known = readings.get(file);
    // What the log said when it was last read, if it is unwritten since.
    const kept =
      known?.size === written.size && known.mtimeMs === written.mtimeMs
        ? known.state
        : undefined;
    if (kept === OVER) {
      read.set(file, { ...written, state: OVER });
      return;
    }
    const state = kept ?? parsedLog(file);
    // Removed since its stat: no session to relay, as above.
    if (state === null) return;
    const held = tracked.has(sessionId);
    const named = state.process?.kind === "named" ? state.process : null;
    // [LAW:one-source-of-truth] A start that began after the log named its
    // pid holds a pid the log's own process left behind. The start time
    // drops the second's fraction, so this errs only toward the same
    // process, and a session whose process runs on is never judged replaced.
    const began = named === null ? undefined : running.get(named.pid);
    const replaced =
      named !== null && typeof began === "number" && began > named.namedAtMs
        ? `its process ${named.pid} was replaced by one started after its log named it`
        : null;
    // A session is relayed while it is the one its process is in: not once
    // its log says it ended (its process may run on in the next session,
    // whose reports must be the only ones naming it), nor once its process
    // has exited or another holds its pid.
    const over = state.ended
      ? "its log records that the session ended"
      : named !== null && !world.probe.alive(named.pid)
        ? `its process ${named.pid} has exited`
        : replaced;
    read.set(file, { ...written, state: over === null ? state : OVER });
    if (over !== null) {
      failures.forget(`delivery ${sessionId}`);
      if (held) {
        tracked.delete(sessionId);
        opts.log(
          "info",
          `muse-feed: session ${sessionId} ended (${over}); its bar will be removed by the daemon cleanup pass`,
        );
      }
      // [LAW:nothing-unseen] A crashed session's log names a pid a later
      // start holds, and a feeder started after the crash never relayed it:
      // the log says why that session draws no bar.
      else if (over === replaced)
        sayOnce(
          "info",
          `muse-feed: session ${sessionId} is not relayed: ${replaced}`,
        );
      return;
    }
    // Only a process the feeder was started for is relayed. Neither of these
    // is over: a start for its process, or its pid once logged, relays it.
    if (state.process === undefined) {
      sayOnce("info", `muse-feed: session ${sessionId} names no process yet`);
      return;
    }
    if (state.process.kind === "unread") {
      sayOnce(
        "warn",
        `muse-feed: session ${sessionId} is not relayed: ${state.process.reason}`,
      );
      return;
    }
    if (!running.has(state.process.pid)) {
      sayOnce(
        "info",
        `muse-feed: session ${sessionId}'s process ${state.process.pid} has no start, so it is not relayed`,
      );
      return;
    }
    // [LAW:no-silent-failure] A completion whose usage could not be read is
    // missing from the bar's counts, and the log says why, once.
    for (const reason of state.unreadUsage)
      sayOnce(
        "warn",
        `muse-feed: session ${sessionId}: ${reason}; its tokens are not counted`,
      );
    // Keep the translated transcript current before delivering, so the
    // daemon's folds read this delivery's usage with the delivery.
    const previous = tracked.get(sessionId);
    const transcriptPath = path.join(opts.transcripts, `${sessionId}.jsonl`);
    if (
      state.usage.length > 0 &&
      state.usage.length !== previous?.usageWritten
    ) {
      fs.mkdirSync(opts.transcripts, { recursive: true, mode: 0o700 });
      // [LAW:no-ambient-temporal-coupling] Published by rename: the daemon
      // reads it whenever a delivery lands, and finds the last whole one.
      publishByRename(transcriptPath, translatedTranscript(state) + "\n");
    }
    const hook = hookOf(
      state,
      sessionId,
      state.usage.length > 0 ? transcriptPath : "",
    );
    if (hook === null) {
      sayOnce(
        "info",
        `muse-feed: session ${sessionId}'s log names no workspace or model yet, so it draws nothing yet`,
      );
      return;
    }
    const json = JSON.stringify(hook);
    const now = world.clock.now();
    if (
      previous !== undefined &&
      previous.deliveredJson === json &&
      now - previous.deliveredAt < HEARTBEAT_MS
    )
      return;
    // The session's tmux environment: from its recorded pane, asked when
    // the pane first appears.
    const paneId = state.pane ? musePaneId(state.pane.pane) : undefined;
    const tmuxEnv =
      previous?.tmuxEnv ??
      (paneId !== undefined && state.pane !== undefined
        ? await opts.tmuxEnvForPane(state.pane.socketPath, paneId)
        : undefined);
    deliver(sessionId, hook, tmuxEnv, paneId);
    tracked.set(sessionId, {
      deliveredJson: json,
      deliveredAt: now,
      tmuxEnv,
      usageWritten: state.usage.length,
    });
    if (previous === undefined)
      opts.log(
        "info",
        `muse-feed: sighted Muse session ${sessionId} (${state.name ?? "unnamed"}) in ${state.workspaceRoot ?? state.cwd ?? "?"}`,
      );
  };

  return {
    pass: async (processes: readonly Named[]): Promise<void> => {
      const running = new Map<number, number | null>();
      for (const process of processes) {
        const began = startTimeMs(process.startTime);
        // [LAW:one-source-of-truth] A pid reused within a step has two
        // starts until the stale one is dropped. The latest readable one is
        // the process holding the pid now: no process began with a pid while
        // an earlier one still held it.
        const held = running.get(process.pid) ?? null;
        running.set(
          process.pid,
          held === null || began === null
            ? (began ?? held)
            : Math.max(held, began),
        );
        // [LAW:no-silent-failure] A start time this build cannot read is
        // taken as the process that wrote its log, as an identity missing
        // its start time is never taken for another process (sameProcess).
        if (began === null)
          sayOnce(
            "warn",
            `muse-feed: process ${process.pid}'s start time ${JSON.stringify(process.startTime)} cannot be read, so a session naming it is relayed without knowing whether that process wrote its log`,
          );
      }
      const { files, unreadable } = sessionFiles(sessionsRoot);
      if (unreadable.length === 0)
        failures.ok("walk", "muse-feed: every sessions directory reads again");
      else
        failures.failed(
          "walk",
          `muse-feed: cannot read ${unreadable.join("; ")}`,
        );
      // [LAW:nothing-unseen] A pass that found no log is told from one that
      // relayed nothing: a feeder started on another data directory says so.
      if (files.length === 0)
        sayOnce("info", `muse-feed: no session logs under ${sessionsRoot} yet`);
      const read = new Map<string, Reading>();
      for (const file of files) {
        try {
          await relay(file, running, read);
          failures.ok(`log ${file}`, `muse-feed: ${file} reads again`);
        } catch (error) {
          // One session's failure stops no other.
          failures.failed(
            `log ${file}`,
            `muse-feed: ${file}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      readings = read;
    },
    settled: async () => {
      await Promise.allSettled([...inFlight]);
    },
  };
}
