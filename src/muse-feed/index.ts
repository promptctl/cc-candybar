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
import { parseArgs } from "node:util";
import {
  CONFIG_ENV,
  CONFIG_FLAGS,
  detectConfigEnv,
  isConfigFlag,
} from "../config-hint.js";
import { explicitConfigPath } from "../utils/user-path.js";
import type { Host, World } from "../host.js";
import type { LaunchContext } from "../proc/launcher.js";
import {
  hookOf,
  musePaneId,
  parseMuseSession,
  translatedTranscript,
  type MuseHook,
  type MuseSessionState,
} from "./parse.js";

const POLL_MS = 1_000;
const HEARTBEAT_MS = 30_000;

export interface MuseFeedOptions {
  readonly sessionsRoot: string;
  // The client entry to deliver through: this same binary, run as the
  // statusline client (stdin carries the payload, stdout is discarded).
  readonly clientEntry: string;
  // The interpreter and its leading arguments for that entry, named by the
  // process main: a bundled run is plain node, a checkout run carries its
  // loader flags.
  readonly clientBin: string;
  readonly clientPreArgs: readonly string[];
  // [LAW:single-enforcer] The config the deliveries name, so a Muse session
  // can be drawn on the pane lane whatever the user's own statusline config
  // selects: the feeder's config flags, passed on to each client, and its
  // CC_CANDYBAR_CONFIG, set in each client's environment. Each is read by the
  // rules every client's config is read by and made absolute against the
  // directory the feeder was started in, since each delivery runs in its
  // session's directory.
  readonly configArgs: readonly string[];
  readonly configEnv: string | undefined;
  readonly once?: boolean;
  // The TMUX environment value for a session's pane, asked of the tmux
  // server at its socket by the process main: a Muse log names the pane
  // and socket but no server, so the feeder holds no tmux hint of its own
  // to address the pane with.
  readonly tmuxEnvForPane: (
    socketPath: string,
    paneId: string,
  ) => Promise<string | undefined>;
  // The launch context deliveries spawn under, named by the process main:
  // the owner's own environment, so a delivery's client reads the same
  // machine facts this feeder's process reads. Each delivery runs in its
  // session's own directory, whatever directory this names.
  readonly launchContext: LaunchContext;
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

// A session whose log says it ended or whose process has exited.
const OVER = "over";

// What a log said when it was read, by when it was last written.
interface Reading {
  readonly size: number;
  readonly mtimeMs: number;
  readonly state: MuseSessionState | typeof OVER;
}

const sessionsRootOf = (host: Host): string =>
  path.join(
    host.env.XDG_DATA_HOME ?? path.join(host.home, ".local", "share"),
    "muse",
    "sessions",
  );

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
  opts: MuseFeedOptions,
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
      args: [...opts.clientPreArgs, opts.clientEntry, ...opts.configArgs],
      envOverlay: {
        [CONFIG_ENV]: opts.configEnv ?? null,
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

export async function runMuseFeed(
  world: World,
  opts: MuseFeedOptions,
): Promise<void> {
  const transcriptDir = transcriptDirOf(world.host);
  fs.mkdirSync(transcriptDir, { recursive: true });
  const tracked = new Map<string, Tracked>();
  // Each unread usage the log has said, by its session and its reason, which
  // names its completion.
  const unreadSaid = new Set<string>();
  // [LAW:carrying-cost] What each log under the root said when it was last
  // read, by its size and the time it was last written: a log unchanged
  // since says nothing new, so it is not read again. A session found over
  // keeps only that it is, so the history under the root costs neither a
  // read per tick nor its parse held for the feeder's life. Each tick keeps
  // only the logs it found.
  let readings = new Map<string, Reading>();
  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking) return; // a slow pass finishes before the next begins
    ticking = true;
    try {
      const read = new Map<string, Reading>();
      for (const file of sessionFiles(opts.sessionsRoot)) {
        const sessionId = path.basename(path.dirname(file));
        let written: Pick<Reading, "size" | "mtimeMs">;
        try {
          const { size, mtimeMs } = fs.statSync(file);
          written = { size, mtimeMs };
        } catch {
          continue; // removed since it was listed
        }
        const known = readings.get(file);
        // What the log said when it was last read, if it is unwritten since.
        const kept =
          known?.size === written.size && known.mtimeMs === written.mtimeMs
            ? known.state
            : undefined;
        if (kept === OVER) {
          read.set(file, { ...written, state: OVER });
          continue;
        }
        let state: MuseSessionState;
        if (kept !== undefined) state = kept;
        else {
          let text: string;
          try {
            text = fs.readFileSync(file, "utf8");
          } catch {
            continue; // removed since it was listed
          }
          state = parseMuseSession(text.split("\n"));
        }
        const held = tracked.get(sessionId);
        // A session is relayed while it is the one its process is in: not
        // once its log says it ended (its process may run on in the next
        // session, whose reports must be the only ones naming it), nor once
        // its process has exited. A pid not yet known takes the log's word.
        const over = state.ended
          ? "its log says it ended"
          : state.pid !== undefined && !world.probe.alive(state.pid)
            ? `its process ${state.pid} has exited`
            : null;
        read.set(file, { ...written, state: over === null ? state : OVER });
        if (over !== null) {
          if (held !== undefined) {
            tracked.delete(sessionId);
            opts.log(
              "info",
              `muse-feed: session ${sessionId} ended (${over}); its bar retires with the daemon's sweep`,
            );
          }
          continue;
        }
        // [LAW:no-silent-failure] A completion whose usage could not be read
        // is missing from the bar's counts, and the log says why, once.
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
        if (
          state.usage.length > 0 &&
          state.usage.length !== held?.usageWritten
        ) {
          fs.writeFileSync(transcriptPath, translatedTranscript(state) + "\n");
        }
        const hook = hookOf(
          state,
          sessionId,
          state.usage.length > 0 ? transcriptPath : "",
        );
        if (hook === null) continue;
        const json = JSON.stringify(hook);
        const now = world.clock.now();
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
        if (
          paneId !== undefined &&
          state.pane !== undefined &&
          tmuxEnv === undefined
        )
          tmuxEnv = await opts.tmuxEnvForPane(state.pane.socketPath, paneId);
        deliver(world, opts, hook, tmuxEnv, paneId);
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
      }
      readings = read;
    } finally {
      ticking = false;
    }
  };
  await tick();
  if (opts.once) return;
  world.clock.every("muse-feed poll", POLL_MS, () => void tick());
  // Runs until the pane or terminal that owns it closes.
  await new Promise<void>(() => {});
}

// [LAW:parse-dont-validate] The feeder's options, from its flags. Its config
// flags are the ones every client takes, each passed on with the path it
// names made absolute.
export const museFeedOptions = (
  args: readonly string[],
  // The directory the feeder was started in.
  cwd: string,
  host: Host,
  clientEntry: string,
  clientBin: string,
  clientPreArgs: readonly string[],
  tmuxEnvForPane: MuseFeedOptions["tmuxEnvForPane"],
  launchContext: LaunchContext,
  log: MuseFeedOptions["log"],
): MuseFeedOptions => {
  const { values, tokens } = parseArgs({
    args: [...args],
    options: {
      ...CONFIG_FLAGS,
      "sessions-root": { type: "string" },
      once: { type: "boolean" },
    },
    strict: true,
    tokens: true,
  });
  return {
    sessionsRoot: values["sessions-root"] ?? sessionsRootOf(host),
    // A flag that names no file passes on as it was given, for the client's
    // own reading to judge.
    configArgs: tokens.flatMap((token) =>
      token.kind === "option" && isConfigFlag(token.name)
        ? [
            token.rawName,
            explicitConfigPath(cwd, token.value, host.home) ??
              token.value ??
              "",
          ]
        : [],
    ),
    configEnv: detectConfigEnv(host, cwd),
    clientEntry,
    clientBin,
    clientPreArgs,
    tmuxEnvForPane,
    launchContext,
    once: values.once ?? false,
    log,
  };
};
