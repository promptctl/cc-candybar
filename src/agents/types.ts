// [LAW:locality-or-seam][LAW:types-are-the-program] The one value that says
// everything cc-candybar knows about one coding agent. Core modules resolve
// the agent once and read its facts here; none branches on an agent's name
// or keeps a per-agent table of its own.

import type { PromptDriver } from "../claude-input/prompt-screen.js";
import type { StatuslineFooter } from "../render/statusline-geometry.js";
import type {
  Environment,
  SessionVariables,
} from "../daemon/foundations/session-env.js";
import type { ClientHints } from "../daemon/foundations/protocol.js";
import type { Outcome } from "../utils/outcome.js";
import type { TranscriptFormat } from "../utils/transcript-types.js";
import type { HookSections } from "./hook-readers.js";

export interface SightingFactsFailed {
  readonly cost?: string;
  readonly costMetrics?: string;
  readonly context?: string;
  readonly fiveHour?: string;
  readonly sevenDay?: string;
}

export interface SightingFacts {
  readonly costUsd?: number;
  readonly durationMs?: number;
  readonly apiDurationMs?: number;
  readonly linesAdded?: number;
  readonly linesRemoved?: number;
  readonly context?: {
    readonly windowSize: number;
    readonly usedPercentage?: number | null;
    readonly remainingPercentage?: number | null;
    readonly currentUsage?: {
      readonly inputTokens: number;
      readonly cacheCreationInputTokens: number;
      readonly cacheReadInputTokens: number;
    } | null;
  };
  readonly rateLimits?: {
    readonly fiveHour?: {
      readonly usedPercentage: number;
      readonly resetsAt: number;
    } | null;
    readonly sevenDay?: {
      readonly usedPercentage: number;
      readonly resetsAt: number;
    } | null;
  };
  readonly activity?: "busy" | "idle";
  readonly effortLevel?: string;
  readonly sessionName?: string;
  // The terminal's width, when the agent reports it in its payload.
  readonly terminalWidth?: number;
  // What keeps the agent's prompt from taking a typed line now, said as the
  // person at the bar can act on it, when the agent reports one.
  readonly inputBlockedBy?: string;
}

// [LAW:types-are-the-program] Who the session is: the id the checkpoint
// parses, and whether the agent has started a conversation under it. A
// session with no conversation yet is named by the agent's process.
export interface SessionIdentity {
  readonly rawId: unknown;
  readonly conversation: "started" | "pending";
}

// [LAW:parse-dont-validate] The agent's own reading of a payload that passed
// the checkpoint's common shape: the session it names, its sections each as
// its own outcome, and its facts under the names every bundled segment reads.
export interface ParsedHook {
  readonly identity: Outcome<SessionIdentity>;
  // The agent's process as the payload names it: a feeder's, which relays
  // many sessions from its own process; undefined where the payload names
  // none.
  readonly pid: number | undefined;
  readonly sections: HookSections;
  readonly facts: AgentScalarFacts;
}

export interface AgentHookProfile {
  // Matches a raw statusLine payload this agent sends. A payload no profile
  // matches and that names no agent is Claude Code's.
  match(raw: Record<string, unknown>): boolean;
  // Documented top-level keys accepted without "unknown field" warnings.
  readonly knownTopLevelFields: ReadonlySet<string>;
  // Top-level keys carrying the user's account details, which never enter a
  // sighting or a recording.
  readonly privateFields: ReadonlySet<string>;
  // `parentPid` is the statusline client's parent process, which is the
  // agent's own when the agent spawns the client.
  parse(
    raw: Record<string, unknown>,
    parentPid: number | undefined,
  ): ParsedHook;
}

export type AgentScalarFacts = Pick<
  SightingFacts,
  | "effortLevel"
  | "sessionName"
  | "activity"
  | "terminalWidth"
  | "inputBlockedBy"
>;

// What clicks may ask of the agent: typed into its pane through the agent's
// own prompt protocol, bar-owned menu state only, or nothing.
export type AgentActions =
  | { readonly kind: "none" }
  | { readonly kind: "menu" }
  | {
      readonly kind: "pane";
      readonly driver: PromptDriver;
    };

// [LAW:types-are-the-program] The subcommands of the feeders candybar ships:
// each is the one command that relays an agent's sessions, started for the
// person by a launch or by the agent's own session-start hook.
export type ShippedFeederCommand = "muse-feed";

// A feeder candybar ships for an agent: its command, and its place, the
// directory it keeps its lease, its starts, its log and install's record in,
// which the agent gives a plugin inside its data directory. One data
// directory has one place, so a starter that knows the directory the agent
// runs under knows the one feeder that relays it.
export interface ShippedFeeder {
  readonly command: ShippedFeederCommand;
  placeOf(dataDir: string): string;
  // [LAW:one-source-of-truth] The inverse of `placeOf`, stated beside it: the
  // data directory a place sits in, for the agent's hook, which is handed
  // its place by the agent. Null for a path that is no place of this feeder.
  dataDirOfPlace(place: string): string | null;
}

// How the statusline client relates to the agent: spawned by the agent
// itself, so the client's parent process is the agent's; or relayed by a
// feeder process serving many sessions, which names each session's process
// in the payload or not at all, and which candybar ships and starts, or not.
export type ClientRelation =
  | { readonly kind: "child" }
  | { readonly kind: "feeder"; readonly shipped: ShippedFeeder | null };

// [LAW:one-source-of-truth] Whether the agent shows what its statusline
// client prints: an agent that spawns the client draws its output as its
// statusline, and a feeder runs the client and discards what it prints. A
// renderer that draws in or over that statusline (src/config/lanes.ts) can
// draw only for an agent that shows it.
// [LAW:types-are-the-program] Total over the relation's kinds, so a new
// kind is a compile error here rather than a silent answer.
export const showsStatusline = (client: ClientRelation): boolean => {
  switch (client.kind) {
    case "child":
      return true;
    case "feeder":
      return false;
  }
};

// One transcript the today scan found.
export interface DiscoveredTranscript {
  readonly rawSessionId: string;
  readonly path: string;
}

// The directory listing a transcript walk needs, passed in by the daemon so
// agent modules hold no filesystem imports. `undefined` is a directory that
// is gone; any other failure rejects.
export interface DirectoryEntry {
  readonly name: string;
  readonly isDirectory: boolean;
}

export interface TranscriptListing {
  readonly readdir: (
    dir: string,
  ) => Promise<readonly DirectoryEntry[] | undefined>;
}

// [LAW:types-are-the-program] Everything the usage store needs to find one
// agent's transcripts for `today`, independent of the agent's layout.
export interface TodayTarget {
  readonly key: string;
  readonly label: string;
  readonly roots: readonly string[];
  readonly format: TranscriptFormat;
  transcripts(fs: TranscriptListing): Promise<readonly DiscoveredTranscript[]>;
}

// [LAW:types-are-the-program] How a session the agent starts is named before
// it reports, so the bar that sights it at birth names the session the
// agent's own reports will: an id candybar chooses, matching `idPattern`
// the agent accepts, passed after `idArgs`; the agent's own process id
// after `prefix`, the id its hook names a session with no conversation yet;
// or an id the agent chooses itself and says only in its reports, so its
// launch sights nothing at birth and holds the session its first report
// names.
// Only an agent that starts under an id candybar chooses can restart a
// session in place, since a restart that finds nothing saved starts the same
// session again under its id: its `relaunch` says how, or is null. Read
// through `birthOf` and `relaunchOf`
// (src/agents/launch.ts).
export type SessionBirth =
  | {
      readonly by: "candybar";
      readonly idArgs: readonly string[];
      // The ids it starts under, as a regular expression's source.
      readonly idPattern: string;
      readonly relaunch: AgentRelaunch | null;
    }
  | { readonly by: "process"; readonly prefix: string }
  | { readonly by: "agent" };

// [LAW:types-are-the-program] The facts that start an agent, as values: its
// program (a name on PATH, or a path), the variables it always starts with,
// the arguments that start it afresh, the arguments that come before a
// conversation's id to continue that conversation (null for an agent that
// cannot continue one), the flag that passes it one added directory (null
// for an agent that takes none, which starts without them), and how a
// session it starts is named at birth. Where it starts, its data directory's
// variable (sessionVariables.dataDir) and the order of it all are the core's
// to apply, once, for every agent (src/agents/launch.ts).
export interface AgentLaunch {
  readonly program: string;
  readonly env: ReadonlyArray<readonly [name: string, value: string]>;
  readonly startArgs: readonly string[];
  readonly resumeArgs: readonly string[] | null;
  readonly addDirFlag: string | null;
  readonly birth: SessionBirth;
}

// What the agent's own option parser takes after a flag: nothing, exactly one
// token, one token when the next does not start with `-`, or every token up
// to the next that does.
export type FlagArity = "none" | "one" | "optional" | "variadic";

// What a restart does with an option the running session was started with:
// carries it (a runtime option such as the model), drops it (a one-shot
// action, or a choice of session the restart makes itself), or refuses to
// restart a session started with it.
export interface CarriedFlag {
  readonly arity: FlagArity;
  readonly carry: "keep" | "drop" | "refuse";
}

// [LAW:types-are-the-program] The agent defines how to preload the attach
// launcher, which options a restart can carry, and which directories it
// manages itself. An unknown option has no restart rule.
export interface AgentRelaunch {
  readonly preloadVariable: string;
  readonly carriedFlags: ReadonlyMap<string, CarriedFlag>;
  readonly managedDirMarker: string;
}

export interface AgentDefinition<Id extends string = string> {
  readonly id: Id;
  readonly displayName: string;
  // The variables the agent sets in shells it spawns that name the session
  // (`cc-candybar <renderer>` reads the id) and its directories.
  readonly sessionVariables: SessionVariables;
  // The variables the agent's runtime sets in every process it spawns that
  // would change how an agent started from one runs (Claude Code's CLAUDECODE
  // tells a Claude Code it runs inside another): a session started afresh or
  // again from a running one's environment starts without them.
  readonly spawnedVariables: readonly string[];
  // Columns the agent's own statusline gutter takes from the terminal.
  readonly statuslineReserve: number;
  // The rows the agent shows of a statusline in its terminal, measured on
  // the agent.
  readonly statuslineFooter: StatuslineFooter;
  readonly client: ClientRelation;
  readonly hook: AgentHookProfile;
  readonly actions: AgentActions;
  // The data directory the session's environment names for this agent
  // (Claude Code's config directory, Antigravity CLI's app data directory),
  // or undefined for the agent's default. Read once at the render checkpoint.
  dataDirOf(
    env: Environment,
    hints: ClientHints,
    cwd: string,
  ): string | undefined;
  readonly transcripts: {
    readonly format: TranscriptFormat;
    // The file a reported transcript path names on disk, from the path and
    // the session's data directory alone. The home is asked for only when
    // the path needs it.
    resolvePath(
      reported: string,
      dataDir: string | undefined,
      home: () => string,
    ): string;
    // The tree `today` sums over, or absent for an agent with none.
    today(dataDir: string | undefined, home: string): Outcome<TodayTarget>;
  };
  // The settings file holding the agent's auto-compact setting, or null for
  // an agent with no such setting.
  autoCompactSettings(dataDir: string | undefined, home: string): string | null;
  // The directory of the agent's per-process session records, or null for an
  // agent that writes none.
  processRecordDir(dataDir: string | undefined, home: string): string | null;
  // The context window an agent's sessions fill when its hook states none,
  // or null for an agent with no one window: its context then reads as
  // tokens with no share of a window, never as another agent's window.
  readonly contextWindow: number | null;
  // What starts the agent, or null for an agent cc-candybar cannot start.
  readonly launch: AgentLaunch | null;
}

// [LAW:types-are-the-program] An agent cc-candybar can start: its launch
// facts, and the variables they set, from its one definition.
export type LaunchableAgent = Pick<AgentDefinition, "sessionVariables"> & {
  readonly launch: AgentLaunch;
};
