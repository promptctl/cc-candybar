// What a feeder candybar ships is told and what it hands its pass, apart
// from any agent: an agent's definition names its feeder by these
// (src/agents/types.ts), and the feeder's lifecycle runs it by them
// (src/feeder/hold.ts).

import type { Host, World } from "../host.js";
import type { LaunchContext } from "../proc/launcher.js";
import type { DaemonLogger } from "../utils/logger.js";

// [LAW:one-source-of-truth] One start of a feeder, for one process of its
// agent: the facts of that agent's sessions as the start saw them. One
// feeder relays the sessions of every process it was started for, each by
// its own start's facts, so no start's environment decides for another's
// sessions.
export interface FeederStart {
  readonly pid: number;
  // The agent process's kernel start time, which tells it from a later
  // process given the same pid; null where it could not be read.
  readonly startTime: string | null;
  // The agent's data directory, which its sessions are found under.
  readonly dataDir: string;
  // The config the process's sessions draw under, by its absolute path, as
  // `CC_CANDYBAR_CONFIG` names one to a client; null for the person's own.
  readonly config: string | null;
}

// One look at the sessions of the processes `starts` names, each still
// running: delivers each live one.
export type FeederPass = (starts: readonly FeederStart[]) => Promise<void>;

// How a pass delivers: through this same candybar, run as the statusline
// client, under the owner's environment.
export interface FeederDelivery {
  // The client entry to deliver through, the bundle the feeder runs.
  readonly clientEntry: string;
  // The interpreter and its leading arguments for that entry: a bundled run
  // is plain node, a checkout run carries its loader flags.
  readonly clientBin: string;
  readonly clientPreArgs: readonly string[];
  readonly launchContext: LaunchContext;
  // The TMUX value for a pane, asked of the tmux server at its socket by the
  // process main, for an agent whose log names its pane and socket but no
  // server; undefined when the server does not answer.
  readonly tmuxEnvForPane: (
    socketPath: string,
    paneId: string,
  ) => Promise<string | undefined>;
  readonly log: DaemonLogger;
}

// [LAW:locality-or-seam] The feeder candybar ships for an agent, as its
// definition states it.
export interface ShippedFeeder {
  // The `cc-candybar` subcommand that runs it.
  readonly command: string;
  // The agent's data directory as a process with this host's environment
  // finds it: what a start that is not told it records.
  readonly dataDir: (host: Host) => string;
  // The feeder's pass, made once for the feeder's life.
  readonly pass: (world: World, delivery: FeederDelivery) => FeederPass;
}
