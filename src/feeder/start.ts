// Starting the feeder candybar ships for an agent, for one process of that
// agent: `cc-candybar feed <agent> --for <pid> --data-dir <dir>`, which the
// agent's own session-start hook runs, and every `cc-candybar launch` of the
// agent. A start records the process's facts, then starts a feeder, which
// takes the lease from any feeder already running (src/feeder/hold.ts), so a
// start is never lost to a feeder on its way out.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { LAUNCH_ID_VARIABLE } from "../agents/launch-hint.js";
import { REGISTERED_AGENTS } from "../agents/registry.js";
import type { AgentDefinition } from "../agents/types.js";
import { CONFIG_ENV, detectConfigEnv } from "../config-hint.js";
import { FRESH_AGENT_UNSET } from "../daemon/fresh-agent.js";
import { readHostBundle, whyUnusable } from "../daemon/host-bundle.js";
import { DaemonLog } from "../daemon/log.js";
import { feederPaths } from "../daemon/paths.js";
import type { World } from "../host.js";
import { INHERIT_FROM_OWNER } from "../proc/launcher.js";
import { makeFeederDirs, recordStart } from "./starts.js";
import { shippedFeederOf } from "./shipped.js";
import type { ShippedFeeder } from "./types.js";

// [LAW:one-source-of-truth] A feeder relays every process it was started
// for, each by its own start's facts (src/feeder/starts.ts), so it carries
// no variable that names one session or one start: none a fresh agent
// started from a session must not inherit, not the launch id, which would
// send every session it relays through a check against the one launch that
// happened to start it, and no config.
const FEEDER_UNSET: readonly string[] = [
  ...FRESH_AGENT_UNSET,
  LAUNCH_ID_VARIABLE,
  CONFIG_ENV,
];

// [LAW:types-are-the-program] What a start came to: the feeder started, or
// it could not start, and why.
export type StartOutcome =
  | { readonly kind: "started" }
  | { readonly kind: "refused"; readonly reason: string };

export interface StartWorld extends Pick<World, "host" | "probe"> {
  readonly launcher: Pick<World["launcher"], "launchDetachedSync">;
  // The directory the start was asked from, which a relative config names a
  // file against.
  readonly cwd: string;
}

// Records the start for the agent process `pid`, whose sessions are under
// `dataDir` and draw under the config the starter names, then starts the
// feeder detached from the installed bundle. Total: whatever stops it is its
// refusal.
export async function startFeeder(
  world: StartWorld,
  shipped: ShippedFeeder,
  pid: number,
  dataDir: string,
): Promise<StartOutcome> {
  try {
    // [LAW:one-source-of-truth] The installed bundle, as a cold daemon is
    // started from: the bundle a start happened to run from can be a store
    // path an upgrade removes.
    const bundle = readHostBundle(world.host);
    if (bundle.kind !== "ok")
      return { kind: "refused", reason: whyUnusable(bundle) };
    const paths = feederPaths(world.host, shipped.command);
    const read = await world.probe.startTime(pid);
    makeFeederDirs(paths);
    recordStart(paths, {
      pid,
      startTime: read.kind === "start" ? read.token : null,
      dataDir,
      // Made absolute here, since each delivery runs in its session's
      // directory.
      config: detectConfigEnv(world.host, world.cwd) ?? null,
    });
    return spawnFeeder(world, bundle.value, shipped.command);
  } catch (error) {
    return {
      kind: "refused",
      reason: `cannot start it for process ${pid}: ${(error as Error).message}`,
    };
  }
}

// What starting an agent's feeder for its process came to: as a start
// does, or nothing, for an agent candybar ships no feeder for.
export type AgentFeed = StartOutcome | { readonly kind: "none" };

// Starts the feeder candybar ships for `agent`, for its process `pid`, from
// a starter whose environment is the person's own: a launch, which says
// where the agent keeps its sessions as the agent it starts finds them.
export async function feedAgent(
  world: StartWorld,
  agent: AgentDefinition,
  pid: number,
): Promise<AgentFeed> {
  const shipped = shippedFeederOf(agent);
  return shipped === null
    ? { kind: "none" }
    : startFeeder(world, shipped, pid, shipped.dataDir(world.host));
}

// Runs the feeder `command` of `bundle`, detached: what every start does
// once its record is written, and what a feeder whose bundle changed does to
// hand over to the installed one.
export function spawnFeeder(
  world: Pick<StartWorld, "host" | "launcher">,
  bundle: string,
  command: string,
): StartOutcome {
  const started = world.launcher.launchDetachedSync({
    // The feeder outlives the directory it was started from, which a worktree
    // removal can take away.
    cwd: world.host.home,
    environment: INHERIT_FROM_OWNER,
    envOverlay: Object.fromEntries(FEEDER_UNSET.map((name) => [name, null])),
    bin: process.execPath,
    args: [bundle, command],
    category: "feeder-start",
  });
  return started.ok
    ? { kind: "started" }
    : {
        kind: "refused",
        reason: `cannot start ${bundle} ${command}: ${started.stderr.trim()}`,
      };
}

// [LAW:one-source-of-truth] The subcommand an agent's hook runs to start its
// feeder: the command table's name for it, and the words of every hook
// install writes.
export const FEED_COMMAND = "feed";

export const FEED_USAGE = `usage: cc-candybar ${FEED_COMMAND} <agent> --for <pid> --data-dir <dir>`;

interface FeedArgs {
  readonly agent: AgentDefinition;
  readonly pid: number;
  readonly dataDir: string;
}

// [LAW:parse-dont-validate] The words of `feed`, as the registered agent
// they name, its process and its data directory.
function parseFeedArgs(args: readonly string[]): FeedArgs {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { for: { type: "string" }, "data-dir": { type: "string" } },
    allowPositionals: true,
    strict: true,
  });
  const [id, ...extra] = positionals;
  if (id === undefined || extra.length > 0) throw new Error("name one agent");
  const agent = REGISTERED_AGENTS.find((registered) => registered.id === id);
  if (agent === undefined) throw new Error(`no agent is named ${id}`);
  const pid = Number(values.for);
  if (!Number.isSafeInteger(pid) || pid <= 0)
    throw new Error(`--for takes the agent's process id, not ${values.for}`);
  const dataDir = values["data-dir"];
  if (dataDir === undefined || !path.isAbsolute(dataDir))
    throw new Error(
      `--data-dir takes the agent's data directory by its absolute path, not ${dataDir}`,
    );
  return { agent, pid, dataDir };
}

// `cc-candybar feed`: 0 once the feeder has started, 1 when it cannot, 2 for
// words it cannot read. A refusal is said, and written to the feeder's log
// too, since the hook that runs it shows its output to no one.
export async function runFeed(
  args: readonly string[],
  world: StartWorld & Pick<World, "clock">,
  say: (line: string) => void,
): Promise<number> {
  let parsed: FeedArgs;
  try {
    parsed = parseFeedArgs(args);
  } catch (error) {
    say(`${(error as Error).message}\n${FEED_USAGE}`);
    return 2;
  }
  const { agent, pid, dataDir } = parsed;
  const shipped = shippedFeederOf(agent);
  if (shipped === null) {
    say(`cc-candybar feed: ${agent.displayName} has no feeder candybar starts`);
    return 1;
  }
  const started = await startFeeder(world, shipped, pid, dataDir);
  if (started.kind === "started") return 0;
  const line = `${agent.displayName}'s feeder did not start for process ${pid}: ${started.reason}`;
  say(`cc-candybar feed: ${line}`);
  await logRefusal(world, shipped.command, line);
  return 1;
}

async function logRefusal(
  world: Pick<World, "host" | "clock">,
  command: string,
  line: string,
): Promise<void> {
  const paths = feederPaths(world.host, command);
  makeFeederDirs(paths);
  fs.mkdirSync(path.dirname(paths.log), { recursive: true });
  const log = new DaemonLog(paths.log, world.clock);
  log.log("warn", line);
  await log.drained();
}
