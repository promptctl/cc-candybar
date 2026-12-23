// The daemon as a value: what it holds, built from its inputs, and its one close.

import { warningOf } from "../proc/launch.js";
import { attachBundleOf } from "./build-currency.js";
import { windowHelper } from "../install/window-runtime.js";
import { attachRelaunch } from "./attach-relaunch.js";
import { originKey } from "../config-hint.js";
import { Saturation, saturatedText, type Saturated } from "./saturation.js";
import { SessionBook } from "./session-book.js";
import type { ListedSessionFileStorage } from "./session-state-file.js";
import { CURRENT_SETTINGS_SCHEMA } from "../renderer-interface/settings-schema.js";
import type { DurableContext } from "../renderer-interface/request-context.js";
import { Runs } from "./runs.js";
import { openAgentWindow } from "./agent-window.js";
import { locations, type DaemonPaths } from "./paths";
import {
  ClaudeInstances,
  type ClaimHolder,
  type Taking,
} from "./claude-instances.js";
import { NO_SOCKET_LINK, socketLink } from "./claude-socket-link.js";
import type { HeardObservation } from "./claude-observation.js";
import type { Host } from "../host";
import type { RepositoryReads } from "./cache/git-service.js";
import { DaemonLog } from "./log";
import type { Inbound } from "./foundations/protocol";
import type { ByteCount } from "./foundations/memory-limit.js";
import type { DaemonParts } from "./daemon-parts.js";
import {
  BadVerbArgs,
  badRequest,
  CrossedFailure,
  DaemonClosing,
  RendererDown,
} from "./foundations/verb-error.js";
import { failureOf } from "./foundations/host-failure.js";
import {
  thrownText,
  type ReportedThrow,
  type ReportingClock,
} from "./task-throws.js";
import { failedWith } from "./foundations/render-answers.js";
import {
  handleRequest,
  refuseClosingInbound,
  refuseClosingReply,
  replyTo,
  type HandledRequest,
  type Reply,
  type ReplyRequest,
} from "./reply.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import type { LaunchOwner, Settled, TestableLauncher } from "../proc/launch";
import type { DaemonLogger } from "../utils/logger";
import { makeBinaryWatch, type BundleStat } from "./binary-watch";
import { createPayloadProviders } from "./payload-providers";
import { Pricing, type FetchPricing } from "./cache/pricing";
import { runTeardown, type TeardownStep } from "../utils/teardown";
import { waitWithin } from "../utils/reading";
import { FileEventDelivery } from "./cache/file-events";
import { sleep, timeoutSignal, type Timekeeper } from "../time";
import { type Acceptance } from "./foundations/request-event.js";
import { RefreshLedger } from "../utils/refresh-ledger";
import { SourceRuns } from "./source-runs";
import type {
  WatcherRegistry,
  WatcherCounters,
  WatcherLogger,
} from "./cache/watchers";
import { RuntimeStats } from "./stats";
import { makeLimits, type LimitsDeps } from "./limits";
import { RenderSightings } from "./render-sightings";
import { StatedTroubles } from "./stated-troubles";
import { Collector } from "./collector.js";
import { FrameFeeds } from "./frame-feed.js";
import { PaneVisibility } from "./pane-visibility.js";
import { logIssueChanges } from "./issue-log.js";
import type { TmuxReads, TmuxServerObserver } from "./tmux-server-observer.js";
import {
  TmuxSourceAuthority,
  type SourceClaim,
  type createTmuxSourceEdges,
} from "./tmux-source-authority.js";
import { LaunchedSessions } from "./launched-sessions.js";
import type { ProcessProbe } from "../proc/process-fingerprint.js";
import { paneHint, paneKey, tmuxPaneOf, type TmuxHint } from "../tmux-hint.js";
import { printSite } from "../render/printed-statusline.js";
import { holdSite, type SiteHold, type TerminalOf } from "./print-sites.js";
import {
  span,
  type Launcher,
  whyFailed,
  launcherIn,
  OWNER_CONTEXT,
  type ContextualLauncher,
} from "../proc/launcher.js";
import type { BarPaneEdge } from "./lane-setup.js";
import type { ClaudeInputEdge } from "../claude-input/typing.js";
import { clickLaunchVia } from "./foundations/click-launch.js";
import { Acts } from "./acts.js";
import { PanelHandoffs } from "./panel-handoff.js";
import { WindowFollowers } from "./window-followers.js";
import { DeclaredSurfaces } from "./declared-bar-panes.js";
import { stripBound } from "./strips.js";
import { agentOf } from "../agents/registry.js";
import { linkSignerOver } from "../click/link-signer.js";
import { authorizeRun } from "./foundations/run-authorization.js";
import { tryClickViaDaemon } from "./client.js";
import { describeFailure } from "./client-transport.js";
import { isBarLink } from "../click/wire.js";
import { readDrawnLink } from "../renderer-interface/wire-parse.generated.js";
import { lineOf } from "../renderer-interface/wire-read.js";
import {
  publishLink,
  publishingFrames,
} from "./foundations/frame-publication.js";
import type { Asked } from "../utils/outcome.js";
import { instantAt, type Instant } from "../utils/instant.js";
import {
  rendererHost,
  type RendererHost,
  type TurnTrace,
} from "./renderer-host.js";
import {
  RendererStores,
  SessionStores,
  type SessionStorage,
} from "./session-stores.js";
import { SessionContinuity } from "./session-continuity.js";
import { BarSelection } from "./bar-selection.js";
import { KeyboardFocus, watchedClients } from "./keyboard-focus.js";
import { WindowDemands } from "./window-demand.js";
import { DisplayBinding, type BoundDisplay } from "./window-binding.js";
import {
  behindText,
  reportLine,
  reportText,
  type StoreReport,
  type StoreStanding,
  type StoreUnsavedWarning,
} from "./foundations/stored-file.js";
import { readRefusals, refusalWarning } from "./feeder-refusals.js";
import {
  watchTargetsOf,
  type WatchReference,
} from "./foundations/watch-targets";
import type { FeederRefusedWarning } from "./foundations/feeder-refused.js";
import {
  environmentOutput,
  isEnvironmentOutput,
} from "./environment-output.js";
import { RendererRecordings } from "./renderer-recording.js";
import type { RecordingFile } from "./recording-file.js";
import type { RendererEngine } from "../config/lanes.js";
import {
  engineInstance,
  rendererNameOf,
  type RendererName,
} from "./foundations/renderer-name.js";
import { randomBytes, randomUUID } from "node:crypto";
import { sessionIdOf, type SessionId } from "./foundations/session-id.js";
import type {
  RendererBoot,
  RequestId,
  SessionConfig,
  Subscriptions,
  TurnRecord,
  Viewers,
} from "../renderer-interface/interface.js";
import type { RendererLink, RendererPort } from "./renderer-process.js";
import type { PanelPorts } from "./webkit-channel.js";
import type { TranscriptParserPort } from "../utils/transcript-parser.js";
import { variableOf, type Environment } from "./foundations/session-env.js";
import {
  joinedEvent,
  recurrence,
  type DaemonEvent,
  type DaemonEventKind,
} from "../utils/event-hold.js";
import { HeldSlot, RecurringEvents, type Shown } from "./held-slot.js";
import { compareStructural, observable, reaction, runInAction } from "mobx";
import type { DaemonFacts } from "../facts/world-state.js";
import { fileEventsWarnings } from "./foundations/file-events-warnings.js";
import { ConfigDiscovery } from "./config-discovery/config-discovery.js";
import { gitAt } from "./readings.js";
import { checkoutObservations } from "./checkout-observations.js";
import { StatuslineTakes } from "./statusline-takes.js";
import type { CheckoutReads } from "../utils/git-root.js";
import {
  RewriteRecovery,
  unrestoredText,
  type RestorationStanding,
  type WriteConfigFile,
} from "./file-rewrites.js";

// How long `open` may take to hand a URL to the browser.
const OPEN_URL_BOUND = span(2000);

// How this daemon's node runs the bundle it was loaded from.
export interface RunningBundle {
  // The digest of the source it was built from, `null` for one that carries
  // none. Daemon stats use it to distinguish builds of the same version.
  readonly digest: string | null;
  // The file the daemon loaded, used to identify its installation.
  readonly path: string;
  // What a bar pane runs.
  readonly node: readonly string[];
  // The files the binary watch stats: a change to any of them restarts the
  // daemon.
  readonly targets: readonly string[];
}

// [LAW:effects-at-boundaries] Everything a daemon does to the machine, as an
// input: it names no real one itself, so a daemon is as isolated as the
// adapters it is handed. src/daemon/production-adapters.ts builds the real
// ones. An adapter that needs what `createDaemon` builds, as the launcher needs
// its stats and its closing signal, is a factory over those.
export interface DaemonAdapters {
  readonly watchers: (owner: {
    counters: WatcherCounters;
    logger: WatcherLogger;
    clock: Timekeeper;
  }) => WatcherRegistry;
  // Available in the installed host. Each test or embedded host chooses its file edge.
  readonly openRecording?: (file: string) => Promise<RecordingFile>;
  readonly accountHome: () => string;
  // The file the daemon's work logs to.
  readonly daemonLog: DaemonLog;
  // What every launch of the daemon's work goes through.
  readonly launcher: (own: LaunchOwner) => TestableLauncher;
  // [LAW:one-source-of-truth] Where the sessions' stores are kept, which the
  // daemon reads once it serves and is then their sole writer, whichever
  // renderer draws a session. Built over the daemon's log: a write in flight
  // at the close finishes after it, and what it logs says so like any other
  // line of the daemon's work.
  readonly sessionStorage: (log: DaemonLogger) => SessionStorage;
  // When an interactive Claude Code process started, by its own record, or
  // null for one that keeps none (src/daemon/session-continuity.ts).
  readonly claudeProcessStart: (
    recordDir: string,
    pid: number,
  ) => string | null;
  // Where the host keeps its book of each session's durable context: the
  // host's own, whichever renderer it runs.
  readonly sessionBook: (
    log: DaemonLogger,
  ) => ListedSessionFileStorage<DurableContext>;
  readonly claudeInput: (launcher: ContextualLauncher) => ClaudeInputEdge;
  readonly repositoryReads?: (
    launcher: Launcher,
    host: Host,
    closing: AbortSignal,
  ) => RepositoryReads;
  readonly nativeWindowSupported: boolean;
  // The terminal a process writes to, where the host can read it.
  readonly terminalOf?: TerminalOf;
  readonly barPaneEdge: (launcher: Launcher, tmux: TmuxReads) => BarPaneEdge;
  readonly tmuxObserver: (
    launcher: Launcher,
    log: DaemonLogger,
  ) => TmuxServerObserver & TmuxReads;
  readonly tmuxSourceEdges: typeof createTmuxSourceEdges;
  // [LAW:one-source-of-truth] The host uses one key to publish and admit
  // terminal clicks.
  readonly linkKey: () => Asked<Buffer>;
  // What the memory backstop reads and writes on the machine.
  readonly limits: (own: {
    readonly startedAtMs: number;
    readonly exit: (code: number) => void;
    readonly launcher: Launcher;
    readonly log: DaemonLogger;
  }) => Omit<LimitsDeps, "limitBytes">;
  // A worktree bundle's executable entry at the host's filesystem boundary.
  readonly rendererEntryOf?: (reported: string) => string;
  // How the binary watch reads the bundle's mtime.
  readonly stat: BundleStat;
  readonly checkoutFiles: CheckoutReads;
  readonly threadCpuMs: () => number | null;
  readonly writeConfigFile: WriteConfigFile;
  // The remote price table's body.
  readonly fetchPricing: FetchPricing;
}

export interface WarmSession {
  readonly bundle: RendererName;
  readonly reported: string;
  readonly engine: RendererEngine;
  readonly live: SessionConfig;
}

// What a daemon takes from the process that runs it: where its files are, what
// it does to the machine, and the numbers it runs by.
export interface DaemonInputs extends DaemonAdapters {
  readonly storesClosed?: () => void;
  readonly replace?: (
    owner: ServedDaemon,
    active: readonly WarmSession[],
  ) => Promise<void>;
  // [LAW:effects-at-boundaries] An embedded view has no follower socket.
  // Its host owns the session until the view closes.
  readonly viewing?: (session: SessionId) => boolean;
  readonly turnTrace?: TurnTrace;
  readonly region: RendererBoot["region"];
  // The composition root selects the renderer transport.
  readonly renderer: RendererPort;
  // [LAW:one-type-per-behavior] And the transcript parse: a worker thread in
  // the daemon's process, in place in a test's or the browser's.
  readonly transcriptParser: TranscriptParserPort;
  readonly bundle: RunningBundle;
  // The name of the renderer it starts with.
  readonly rendererName: RendererName;
  // The running entry can differ from the bundle's module path under a loader.
  readonly rendererEntry?: string;
  // [LAW:one-source-of-truth] What the process knows of its machine: its
  // environment, home and temporary directory. The daemon reads them from here
  // alone, and its launcher's children inherit the same environment.
  readonly host: Host;
  // The paths the daemon itself reads or writes. The files an adapter owns are
  // aimed by the same value at the adapter (production-adapters.ts), so a daemon
  // aimed at a temporary directory writes nowhere else.
  readonly paths: Pick<
    DaemonPaths,
    | "socket"
    | "linkedSocket"
    | "state"
    | "pollMisses"
    | "watchProbe"
    | "pricingCache"
    | "feederRefusals"
  >;
  readonly memoryLimitBytes: ByteCount;
  // [LAW:effects-at-boundaries] The daemon's clock: what it draws and times
  // requests by, and every timer its pieces set. A test holds it by hand.
  // [LAW:one-source-of-truth] `after` runs a request's wait and its backstop on
  // the same clock its budget is figured from, so a held clock holds all three.
  // What its tasks throw lands in the inbox it carries, which every bar shows.
  readonly clock: ReportingClock;
  // [LAW:single-enforcer] The process's one death funnel: the binary watch and
  // the memory backstop end the daemon here, never on their own.
  readonly exit: (code: number) => void;
  // [LAW:effects-at-boundaries] Whether a process still runs, and since when:
  // how a launch's end tells an exited agent from a launcher that died first.
  readonly probe: ProcessProbe;
}

interface DaemonClose {
  readonly settled: Promise<Settled>;
}

interface DaemonResources {
  readonly stats: RuntimeStats;
  readonly launcher: Launcher;
  readonly log: DaemonLogger;
  readonly memoryLimitBytes: ByteCount;
  readonly clock: Timekeeper;
  readonly exit: DaemonInputs["exit"];
  // [LAW:no-ambient-temporal-coupling] Teardown settles before launch reaping,
  // which carries its own outcome. Repeat callers share both waits.
  close(): Promise<DaemonClose>;
}

// [LAW:types-are-the-program] Losing the socket bind only needs these resources.
// A request-capable daemon is produced after loading the stores and renderer.
export interface PreparedDaemon extends Pick<
  DaemonResources,
  "launcher" | "close" | "log"
> {
  warm(active: readonly WarmSession[]): Promise<void>;
  serve(): ServedDaemon;
}

export interface ServedDaemon extends DaemonResources {
  drainForUpgrade(
    active: readonly WarmSession[],
    waitMs: number,
  ): Promise<void>;
  readonly acknowledgeDisplayed: (events: readonly DaemonEvent[]) => void;
  readonly handle: (
    inbound: Inbound,
    timedOut: () => boolean,
    accepted: Acceptance,
    clientLeft: () => boolean,
  ) => Promise<HandledRequest>;
  // The site's in-process request path past the connection's checkpoint.
  readonly reply: (
    req: ReplyRequest,
    timedOut: () => boolean,
    accepted: Acceptance,
    clientLeft: () => boolean,
  ) => Promise<Reply>;
  readonly subscribe: FrameFeeds<CheckedRenderRequest>["subscribe"];
  readonly enroll: DeclaredSurfaces["enroll"];
  // A Claude Code instance's observation, sent by the connection `holder`.
  readonly observeClaude: (
    observation: HeardObservation,
    order: RequestId,
    holder: ClaimHolder,
  ) => Taking;
  // The site resets a simulated file that its watches cannot hear.
  readonly rediscover: () => void;
  readonly written: (file: string) => void;
  // Only the socket owner arms production watchers and the renderer process.
  arm(): void;
}

// [LAW:one-source-of-truth] Draining seals admission immediately. The journal
// barrier lets earlier clicks finish before closing cancels their launches.
type DaemonPhase =
  | { readonly kind: "warming"; readonly active: readonly WarmSession[] }
  | {
      readonly kind: "building" | "built" | "starting" | "serving" | "armed";
    }
  | {
      readonly kind: "draining" | "closing" | "closed";
      readonly done: Promise<DaemonClose>;
    };

// How long the close waits for the renders still owed their judgment. A
// client that reads its answer has it flushed at once, so a flush still going
// is a client that stopped reading a frame its socket could not hold. The
// wait gives that one up well inside the close's allowance (exit-backstop.ts),
// whose kill would cut the log's waiting lines with it.
export const RENDERS_JUDGED_WITHIN_MS = 100;

export function createDaemon(inputs: DaemonInputs): PreparedDaemon {
  // [LAW:no-ambient-temporal-coupling] performance.now() starts again with
  // the host process. All renderers of this host share this clock identity.
  const hostClock = randomUUID();
  const { bundle, memoryLimitBytes, clock, exit, paths, host, replace } =
    inputs;
  // Parsed once, here, and handed to everything that loads a config.
  const locs = locations(host);
  const instant = (): Instant => instantAt(clock);
  let phase: DaemonPhase = { kind: "building" };
  const currentPhase = (): DaemonPhase => phase;
  const serving = (): boolean =>
    phase.kind === "serving" || phase.kind === "armed";
  const cancelling = (): boolean =>
    phase.kind === "closing" || phase.kind === "closed";
  // [LAW:effects-at-boundaries] Render waits end with admission. Launches
  // already in flight can finish through the journal barrier.
  const cancelRenders = new AbortController();
  const cancelWork = new AbortController();
  const log: DaemonLogger = (level, msg) =>
    inputs.daemonLog.log(
      level,
      phase.kind === "closed" ? `after close: ${msg}` : msg,
    );
  // [LAW:one-source-of-truth] One stats record per daemon process, so a stats
  // reply counts every session it serves.
  const stats = new RuntimeStats(clock);
  // [LAW:effects-at-boundaries] A burst of misses cannot evict daemon.log.
  const misses = new DaemonLog(paths.pollMisses, clock);
  const recordings =
    inputs.openRecording &&
    new RendererRecordings(inputs.openRecording, log, clock.detach);
  // [LAW:single-enforcer] The daemon injects its log into both registries so
  // cache + watcher lifecycle events land in daemon.log at the right level.
  // Non-daemon consumers (var-system tests, future library use) take the
  // default debug-routed loggers and never write to daemon log files.
  const watcherRegistry = inputs.watchers({
    clock,
    counters: stats,
    logger: log,
  });
  // [LAW:one-source-of-truth] Whether the OS is delivering this daemon's file
  // events: one owner, started once the bind is won (`arm`).
  const fileEvents = new FileEventDelivery({
    watchers: watcherRegistry,
    logger: log,
    clock,
  });
  // [LAW:one-source-of-truth] The daemon's own faults, as every session's
  // world state carries them: whether file events are heard, what the
  // launcher stands behind, and the events held. Restated whenever any may
  // have moved, and compared whole, so a restatement that moved nothing moves
  // no document.
  // [LAW:no-ambient-temporal-coupling] Declared before the launcher, whose
  // observer restates them.
  const daemonFaults = observable.box<DaemonFacts>(
    { fileEvents: [], launcher: null, unsaved: [], feeders: [], held: [] },
    { deep: false, equals: compareStructural },
  );
  // [LAW:one-source-of-truth] The daemon's own events, each held until no bar
  // can show it: each pipe event of a launched program, how the last renderer
  // process ended, the acts that failed with no session's bar to hold them,
  // and what each of the daemon's tasks threw.
  // [LAW:no-ambient-temporal-coupling] The launcher's factory may report a
  // warning before its launcher can be read. The initial restatement reads
  // it once the launcher exists.
  const restateOnceBuilt = (): void => {
    if (phase.kind !== "building") restateFaults();
  };
  // [LAW:one-source-of-truth] A pipe event is stamped on the clock every
  // render holds events against: the family stamps each event it shows.
  const launchPipes = new RecurringEvents<string, "launch-pipes">(
    clock,
    "launch-pipes",
    (text) => text,
    (text, more, at) => joinedEvent(null, `${text}${recurrence(more)}`, at),
    restateOnceBuilt,
  );
  // [LAW:nothing-unseen] What a store found of its file that it does not
  // hold: a file kept aside, what this build dropped. An event, since once the
  // store saves, those bytes are no longer what the file holds.
  const storeLoads = new RecurringEvents<
    { file: string; text: string },
    "store-load"
  >(
    clock,
    "store-load",
    ({ file }) => file,
    ({ text }, more, at) => joinedEvent(null, `${text}${recurrence(more)}`, at),
    restateOnceBuilt,
  );
  // [LAW:nothing-unseen] What a renderer wrote that this daemon cannot tell
  // the severity of, one event per subject. A renderer's line can carry what
  // a launched command printed, and nothing here can tell which do, so each
  // refuses a recording while it shows.
  const unclassified = new RecurringEvents<
    { about: string; text: string },
    "unclassified"
  >(
    clock,
    "unclassified",
    ({ about }) => about,
    ({ text }, more, at) =>
      environmentOutput(
        joinedEvent(null, `${text}${recurrence(more)}`, at),
        true,
      ),
    restateOnceBuilt,
  );
  // [LAW:no-silent-failure] Statusline requests read too late for the bar to
  // be answered in time, warned on every bar, which the renders that land in
  // time carry. It is said in the log each time it is shown: one line for a
  // stretch of requests, however many came late.
  const saturated = new RecurringEvents<Saturated, "saturated">(
    clock,
    "saturated",
    () => "saturated",
    (reading, more, at) => {
      const text = saturatedText(reading, more);
      log("warn", text);
      return joinedEvent(null, text, at);
    },
    restateOnceBuilt,
  );
  // A file nothing is saved to stands for as long as this daemon runs.
  const unsaved = new Map<string, StoreUnsavedWarning>();
  // [LAW:single-enforcer] A file whose last write failed stands until a write
  // lands. Its own map beside `unsaved`, each with the one writer that sets
  // and clears its rows.
  const behind = new Map<string, StoreUnsavedWarning>();
  // [LAW:single-enforcer] A config file a failed settings write left changed
  // stands until its restoration lands, by the directory entry the write
  // landed in. Its own map beside them, with the one writer that sets and
  // clears its rows.
  const unrestored = new Map<string, StoreUnsavedWarning>();
  // [LAW:single-enforcer] Every store's report on what it read reaches the log
  // and the bar here, whichever store made it and whenever.
  const storeReported = (reports: readonly StoreReport[]): void => {
    for (const report of reports) {
      const { file, found } = report;
      const text = reportText(report);
      log(text === null ? "info" : "warn", reportLine(report));
      if (text === null) continue;
      // [LAW:single-enforcer] An occurrence restates through its family, which
      // holds a recurrence back; a standing row restates here.
      if (found.kind === "refused") {
        unsaved.set(file, { kind: "store-unsaved", file, message: text });
        restateOnceBuilt();
      } else storeLoads.occur({ file, text });
    }
  };
  // [LAW:no-silent-failure] A write a file refuses has no caller to throw
  // into, so its holder tells it here whenever the file's standing changes,
  // and the file stands on every bar until a write lands.
  // [LAW:one-type-per-behavior] One row-writer for every such file, and the
  // one place that asks whether its write failed. `subject` is what makes a
  // row its file's and `file` how the row spells it; `said` is what a failure
  // says, on the bar and in the log, and what a landing logs.
  // [LAW:nothing-unseen] Both changes are logged: the bar alone would not say
  // when a file's row began or ended.
  const stands = (
    rows: Map<string, StoreUnsavedWarning>,
    subject: string,
    file: string,
    error: Error | null,
    said: {
      readonly failed: (error: Error) => string;
      readonly landed: string;
    },
  ): void => {
    if (error === null) {
      rows.delete(subject);
      log("info", said.landed);
    } else {
      const message = said.failed(error);
      rows.set(subject, { kind: "store-unsaved", file, message });
      log("warn", message);
    }
    restateOnceBuilt();
  };
  // A store's file is its own identity.
  const storeStanding = ({ store, file, behind: error }: StoreStanding): void =>
    stands(behind, file, file, error, {
      failed: (failure) => behindText(store, file, failure),
      landed: `${store} (${file}) is current again: a write landed`,
    });
  // [LAW:one-source-of-truth] A restoration's row is its directory entry's,
  // as the recovery keeps it, whatever path the row spells the file by.
  const restorationStanding = ({
    entry,
    file,
    unrestored: error,
  }: RestorationStanding): void =>
    stands(unrestored, entry, file, error, {
      failed: (failure) => unrestoredText(file, failure),
      landed: `${file} is restored: a failed settings write's change to it is put back`,
    });
  // [LAW:one-source-of-truth] Each shipped feeder's place whose latest start
  // was refused, as its refusal file holds it (feeder-refusals.ts): read when
  // the daemon starts serving, whenever a start says it left its outcome, and
  // whenever a file a row stands for changes, so one deleted by hand clears.
  let feederRefusals: readonly FeederRefusedWarning[] = [];
  // [LAW:dataflow-not-control-flow] The poll follows the rows: each file a
  // row stands for, and none while no refusal stands, so a daemon with none
  // reads nothing on a period.
  let refusalsPolled: WatchReference | null = null;
  // [LAW:nothing-unseen] A row that appears, changes or goes is logged: the
  // bar alone would not say when a refusal began or ended.
  const readFeederRefusals = (): void => {
    const read = readRefusals(paths.feederRefusals).map(refusalWarning);
    const before = new Map(feederRefusals.map((row) => [row.file, row]));
    for (const row of read)
      if (before.get(row.file)?.message !== row.message)
        log("warn", row.message.replaceAll("\n", " "));
    const now = new Set(read.map((row) => row.file));
    for (const file of before.keys())
      if (!now.has(file))
        log(
          "info",
          `${file} is gone: its feeder's place has no refusal standing`,
        );
    feederRefusals = read;
    refusalsPolled = watcherRegistry.follow(
      refusalsPolled,
      watchTargetsOf({ named: [...now], whole: [] }),
      readFeederRefusals,
    ).watch;
    restateOnceBuilt();
  };
  const rendererEnded = HeldSlot.single(clock, "renderer-ended", restateFaults);
  const actFailed = HeldSlot.single(clock, "act-failed", restateFaults);
  // [LAW:one-source-of-truth] Each task's error is the one event its subject
  // holds. It is logged in full whenever it is shown on every bar.
  const taskThrows = new RecurringEvents<ReportedThrow, "task-threw">(
    clock,
    "task-threw",
    (reported) => reported.task,
    (reported, more, at) => {
      const { shown, logged } = thrownText(reported, more);
      log("error", logged);
      // A thrown message can carry a launched command's output, and nothing
      // here can tell which do, so each refuses a recording while it shows.
      return environmentOutput(joinedEvent(null, shown, at), true);
    },
    restateFaults,
  );
  // [LAW:one-source-of-truth] Each kind's one owner: what every bar holds
  // and what a shown event is answered by. A kind with no owner does not
  // compile.
  const owners: {
    readonly [K in DaemonEventKind]: {
      held(): Array<Shown<K>>;
      answer(shown: Shown<K>): boolean;
    };
  } = {
    "launch-pipes": launchPipes,
    "renderer-ended": rendererEnded,
    "act-failed": actFailed,
    "task-threw": taskThrows,
    "store-load": storeLoads,
    unclassified,
    saturated,
  };
  const answer = <K extends DaemonEventKind>(shown: Shown<K>): boolean =>
    owners[shown.kind].answer(shown);
  function restateFaults(): void {
    runInAction(() =>
      daemonFaults.set({
        fileEvents: fileEventsWarnings(fileEvents.delivery()),
        launcher: launcher.standing(),
        unsaved: [
          ...unsaved.values(),
          ...behind.values(),
          ...unrestored.values(),
        ],
        feeders: feederRefusals,
        held: Object.values(owners).flatMap((owner): DaemonEvent[] =>
          owner.held(),
        ),
      }),
    );
  }
  // [LAW:single-enforcer] Route all child_process spawns through src/proc/launch:
  // this daemon's launcher meters them into daemon-stats and ends them with it.
  // Its work holds this one, so a closed daemon's launches are refused here,
  // whichever daemon is live by then.
  const launcher = inputs.launcher({
    inherited: host.env,
    stats: stats.launchStats,
    signal: cancelWork.signal,
    // [LAW:no-silent-failure] Each change in whether what the daemon launches
    // dies with it, and each pipe event, is said in daemon.log, and every
    // session's world state carries it, so its warning comes on frames too.
    observeWarnings: (change) => {
      if (change.kind === "job-signal-refused") {
        clock.failed("unreleased job termination", change.error);
        return;
      }
      const { level, message } = warningOf(change);
      log(level, message);
      if (change.kind === "launch-pipes") launchPipes.occur(change.text);
      else restateOnceBuilt();
    },
  });
  // [LAW:single-enforcer] Both client writers acknowledge events at the
  // owner of the daemon's latest occurrences, independent of their renderer.
  const acknowledgeDisplayed = (shown: readonly DaemonEvent[]): void => {
    // Every shown event is answered, none skipped once one has moved.
    const moved = shown.map(answer);
    // [LAW:dataflow-not-control-flow] exception: the faults are compared whole,
    // so an unconditional restatement would move nothing. This runs for every
    // frame a client delivers, so it restates only when a confirmation moved
    // an owner.
    if (moved.includes(true)) restateFaults();
  };
  // [LAW:no-silent-failure] What the clock's tasks threw, taken as it comes,
  // those thrown before this daemon was built included. A task's first throw
  // is logged in full and held on every bar. One while its error is held is
  // counted, whatever it says, so a task failing on every tick moves no bar
  // and writes no line. When the hold ends with throws counted, the latest
  // is held and logged with their count, so a still-failing task shows and
  // logs once a hold.
  const taken = (reported: ReportedThrow): void => {
    stats.tasksThrew++;
    taskThrows.occur(reported);
  };
  // [LAW:no-silent-failure] Taking a throw cannot throw back into the task
  // that threw it: a failure here is logged beside the throw it was taking.
  clock.throws.attach((reported) => {
    try {
      taken(reported);
    } catch (failure) {
      log(
        "error",
        `taking what ${reported.task} threw failed: ${failureOf(failure).detail}; it threw: ${failureOf(reported.thrown).detail}`,
      );
    }
  });
  const linkSigner = linkSignerOver(inputs.linkKey);
  const publishFrame = publishingFrames(linkSigner);
  const sessionBook = new SessionBook(inputs.sessionBook(log), storeStanding);
  const claudeInstances = new ClaudeInstances(log);
  // [LAW:one-source-of-truth] One set of session files for every renderer:
  // a renderer that starts, or takes a session over, is handed what the
  // last one left.
  const sessionStores = new SessionStores(
    inputs.sessionStorage(log),
    {
      watchers: watcherRegistry,
      log,
      told: storeStanding,
      reported: storeReported,
    },
    // A private start may read a view's settings, but cannot take the
    // hold. Its first public input re-reads the predecessor's final writes.
    (session) => (phase.kind === "warming" ? null : nameOf(session)),
  );
  // [LAW:no-ambient-temporal-coupling] Prepare the primary before any host
  // provider installs a timer. A failing session storage or renderer factory leaves
  // the daemon unbuilt and nothing to close.
  const primaryPrepared = prepareRenderer(
    inputs.rendererName,
    bundle.path,
    inputs.rendererEntry ?? bundle.path,
  );
  const renderers = new Map<RendererName, RendererRuntime>();
  // [LAW:no-ambient-temporal-coupling] Routes are observable, so what is
  // derived from where a session renders (the display it is bound to, the
  // helper that watches the keyboard) follows every writer of them.
  const warmRoutes = observable.map<
    SessionId,
    { name: RendererName; origin: string }
  >({}, { deep: false });
  // [LAW:one-source-of-truth] A session's accepted render request selects
  // the renderer that receives its subsequent world state and viewer inputs.
  const routes = observable.map<
    SessionId,
    {
      readonly bundle: RendererName;
      readonly name: RendererName;
      readonly order: RequestId;
    }
  >({}, { deep: false });
  // While a GUI is down its Node peer follows just the binding's config.
  // Repeated requests at the same origin need no turn on the healthy peer.
  const bindingProbes = new Map<
    SessionId,
    { node: RendererName; origin: string | null; ready: boolean }
  >();
  const nameOf = (session: SessionId): RendererName =>
    routes.get(session)?.name ??
    warmRoutes.get(session)?.name ??
    inputs.rendererName;
  const viewersOf = (name: RendererName, viewers: Viewers): Viewers =>
    Object.fromEntries(
      Object.entries(viewers).filter(
        ([session]) => nameOf(session as SessionId) === name,
      ),
    );
  // [LAW:one-source-of-truth] Every renderer and where its memory is, as the
  // backstop and the stats reply both read them.
  const rendererStates = () =>
    [...renderers.values()].filter(runtimeNeeded).map(({ renderer, link }) => ({
      renderer,
      process: link.process(),
    }));
  // [LAW:effects-at-boundaries] Only the daemon that won the socket arms its limits.
  const limits = makeLimits({
    ...inputs.limits({
      startedAtMs: stats.startedAt.getTime(),
      exit,
      launcher,
      log,
    }),
    limitBytes: memoryLimitBytes,
    // Every renderer in a process of its own from its spawn, each judged on
    // its own charge beside the host's. Read only once armed, by when the
    // links below exist.
    renderers: () =>
      serving()
        ? rendererStates().flatMap(({ process }) =>
            process.kind === "spawned" ? [process.process] : [],
          )
        : [],
  });
  const renderSightings = new RenderSightings();
  const statedTroubles = new StatedTroubles(inputs.daemonLog.breaks);
  // [LAW:single-enforcer] The daemon's one record of every source's refreshes:
  // the providers', and each config's user sources (the render cache's).
  const refreshLedger = new RefreshLedger(log);
  restateFaults();
  // [LAW:single-enforcer] The daemon's one owner of every declared source's
  // runs: the collector references each run a session's renderer subscribes to, so
  // one identity is one program however many sessions name it.
  const sourceRuns = new SourceRuns({
    launcher,
    clock,
    ledger: refreshLedger,
    watchers: watcherRegistry,
    fileEvents,
  });
  // [LAW:single-enforcer] The daemon's one price table, which every fold
  // prices by, closed with it.
  const pricing = new Pricing({
    fetch: inputs.fetchPricing,
    cache: paths.pricingCache,
    clock,
    ledger: refreshLedger,
    logger: log,
  });
  // [LAW:one-source-of-truth] One provider per data shape, built once here and
  // shared across every render in this daemon. The render cache owns
  // DSL-state-per-config; these serve the augmented payload that flows through
  // every render.
  const transcriptParser = inputs.transcriptParser({ log });
  const tmux = inputs.tmuxObserver(launcher, log);
  const payloadProviders = createPayloadProviders({
    repositoryReads: inputs.repositoryReads?.(
      launcher,
      host,
      cancelWork.signal,
    ),
    tmux,
    timeZone: inputs.region.timeZone,
    launcher,
    host,
    prices: pricing,
    parser: transcriptParser,
    watchers: watcherRegistry,
    fileEvents,
    clock,
    logger: log,
    ledger: refreshLedger,
    sourceRuns,
  });
  const { managedStorage } = payloadProviders;
  // [LAW:no-ambient-temporal-coupling] The one owner of every `run` program in
  // flight (src/daemon/runs.ts), closed with the daemon.
  const runs = new Runs({
    supersede: (folder, sessionId) =>
      managedStorage.supersede(folder, sessionId),
    launch: launcher.launch,
    environmentOf: (session) => sessionBook.environmentOf(session),
    clock,
  });
  // [LAW:single-enforcer] The host's one performer of the acts the renderer's
  // turns return (src/daemon/acts.ts).
  const programs = (edge: ContextualLauncher) => ({
    launch: clickLaunchVia(edge),
    claudeInput: inputs.claudeInput(edge),
  });
  const desktopPrograms = programs(launcherIn(launcher, OWNER_CONTEXT));
  const acts = new Acts({
    detach: clock.detach,
    programsFor: (session) => {
      // Fixed desktop tools also serve sessionless links and links opened
      // before a restarted host hears from the session again.
      // Runs and SourceRuns require a report for user-configured programs.
      const context =
        session === null ? null : sessionBook.programContextOf(session);
      if (context === null) return desktopPrograms;
      return programs(launcherIn(launcher, context));
    },
    run: (run) => runs.start(run),
    launchAgent: (act) =>
      openAgentWindow(
        {
          launcher,
          environmentOf: (session) => sessionBook.environmentOf(session),
        },
        act,
      ),
    // [LAW:single-enforcer] The pane queue reads the same phase as ingress
    // before any new operation reaches tmux.
    closing: () => !serving(),
    log,
  });
  // A physical follower can reconnect before a new renderer declaration.
  // Retain the server until its last physical or rendering consumer leaves.
  const physical = new Map<TmuxHint, number>();
  let sessionsUsingTerminalPanes = new Set<SessionId>();
  const confirmedLocations = new Map<SessionId, TmuxHint>();
  let interestedSources = new Map<string, TmuxHint>();
  const handoffs: PanelHandoffs = new PanelHandoffs({
    clock,
    seed: () => randomBytes(4).readUInt32LE(),
    visible: (session) => windowFollowers.visible(session),
    terminal: (session) => frameFeeds.terminal(session),
    printed: (session) => {
      const req = frameFeeds.latest(session);
      return req ? windowFollowers.printed(siteOfRequest(req)) : null;
    },
    send(session, owner, command) {
      const link = renderers.get(owner)?.link;
      if (link?.kind === "window") link.configure(session, command);
    },
    released(session, owner, reason) {
      log(
        "info",
        `statusline handoff sid=${JSON.stringify(session)} ${reason}`,
      );
      clock.defer("release statusline panel " + session, () => {
        if (!serving()) return;
        declaredSurfaces.reported();
        const runtime = renderers.get(owner);
        if (runtime) suspendIfUnused(runtime);
      });
    },
  });
  const panelOf = (session: SessionId) =>
    handoffs.owner(session) ?? nameOf(session);
  // [LAW:one-source-of-truth] A neighboring poll or visibility update can
  // refresh every window while a move is in flight. All readers of placement
  // keep using the last released target until that move settles.
  function placementOf(session: SessionId) {
    const held = collector.pendingPlacement(session);
    return held ? held.previous : frameFeeds.latest(session);
  }
  // [LAW:single-enforcer] Where a request's statusline rows print, held at
  // the device a terminal site writes to.
  // [LAW:one-source-of-truth] Held once per request, so its answer's take and
  // every surface that reads the request agree on its site, and a refresh of
  // every window reads the kernel only for requests it has not seen. The
  // request's type is the renderers' too, so the hold is kept beside it here
  // rather than on it.
  const heldSites = new WeakMap<CheckedRenderRequest, SiteHold>();
  const siteOfRequest = (req: CheckedRenderRequest): SiteHold => {
    let held = heldSites.get(req);
    if (held === undefined) {
      held = holdSite(printSite(req), inputs.terminalOf);
      heldSites.set(req, held);
    }
    return held;
  };
  const declaredSurfaces = new DeclaredSurfaces({
    presenting: () => handoffs.sessions(),
    paneOf: (session) => {
      const latest = placementOf(session);
      return latest === null
        ? {
            kind: "refused",
            reason:
              "the daemon holds no request of this session yet, so its pane is not known",
          }
        : tmuxPaneOf(latest.hints.tmux);
    },
    siteOf: (session) => {
      const latest = placementOf(session);
      return latest === null
        ? {
            kind: "refused",
            reason:
              "the daemon holds no request of this session yet, so where its statusline prints is not known",
          }
        : siteOfRequest(latest);
    },
    terminalOwner: (site) => statuslineTakes.taken(site)?.printed.session,
    host: { bundle: bundle.path, node: bundle.node, socket: paths.socket },
    edge: inputs.barPaneEdge(launcher, tmux),
    inPane: (source, act) => acts.inPaneTurn(source, act),
    geometry: (socket) => paneVisibility.geometry(socket),
    interest: (source) => {
      physical.set(source, (physical.get(source) ?? 0) + 1);
      reconcileTmux(source.socket);
      return () => {
        const count = physical.get(source);
        if (count === undefined) return;
        if (count === 1) physical.delete(source);
        else physical.set(source, count - 1);
        reconcileTmux();
      };
    },
    subscribe: (session, subscriber, replaces) =>
      frameFeeds.subscribe(session, subscriber, replaces),
    announce: () => frameFeeds.announce(),
    windows: (desired) => {
      windowFollowers.declare(desired);
    },
    clock,
    log,
  });
  const tmuxSourceEdges = inputs.tmuxSourceEdges(launcher);
  const authority = new TmuxSourceAuthority({
    ...tmuxSourceEdges,
    confirmed: (source, session) => {
      const key = paneKey(source);
      for (const [sid, previous] of confirmedLocations) {
        if (sid !== session && paneKey(previous) === key)
          confirmedLocations.delete(sid);
      }
      const moved = session && confirmedLocations.get(session);
      if (session) confirmedLocations.set(session, source);
      declaredSurfaces.confirmed(source, session);
      if (moved && paneKey(moved) !== key) authority.release(moved);
    },
    log,
  });
  // [LAW:single-enforcer] An agent candybar started ends here, at once: its
  // sessions retire and its pane is given up, as a sweep would retire them
  // once silence had gone on long enough.
  const launches = new LaunchedSessions({
    probe: inputs.probe,
    clock,
    ended: (sessions) => {
      authority.sessionsEnded(sessions);
      for (const session of sessions) collector.ended(session);
    },
    log,
  });
  // Who watches each session's frames (candybar-animation-wbxz.jmm.usl),
  // handed to the renderer, whose feeds draw them, and what each subscriber
  // was sent.
  const frameFeeds: FrameFeeds<CheckedRenderRequest> = new FrameFeeds({
    terminalChanged: (session) => handoffs.arrive(session, "terminal"),
    publishFrame,
    acknowledgeDisplayed,
    requestChanged: (session) => {
      if (collector.pendingPlacement(session)) return;
      declaredSurfaces.reported();
      const req = frameFeeds.latest(session);
      // An evicted session's request is gone, which is no word from it.
      const pane = req ? paneHint(req.hints.tmux) : null;
      if (pane) windowFollowers.heardFrom(session, pane);
      reconcileTmux(pane?.socket, req ?? undefined);
    },
    shown: (req) => paneVisibility.shown(paneHint(req.hints.tmux)),
    watchingChanged: () => reconcileTmux(),
    deliver: async (make) => {
      const sent = await Promise.all(
        [...renderers.values()].filter(runtimeNeeded).map(({ renderer }) =>
          renderer.deliver(
            "viewers",
            () => ({
              kind: "event",
              event: {
                kind: "viewers",
                viewers: viewersOf(renderer.name, make()),
              },
            }),
            [],
          ),
        ),
      );
      return (
        sent.find((turn) => turn.kind !== "answered") ?? { kind: "answered" }
      );
    },
    log,
  });
  const paneVisibility = new PaneVisibility(
    tmux,
    {
      changed: (socket, view) => {
        authority.observed(socket, view);
        declaredSurfaces.observed(socket, view);
        frameFeeds.announce();
      },
      moved: (socket) => {
        windowFollowers.tmuxMoved(socket);
        for (const session of handoffs.sessions()) handoffs.arrive(session);
        declaredSurfaces.moved(socket);
      },
    },
    log,
    clock,
  );
  // [LAW:one-source-of-truth] Each site's reader answers for its reads: a
  // pane's tmux server, or the window helper reading a terminal's screen.
  const statuslineTakes: StatuslineTakes = new StatuslineTakes((site, why) => {
    if (site.kind === "terminal") return windowFollowers.readScreen(site, why);
    const { socket } = site.pane;
    const ticket = paneVisibility.readEarly(socket, why);
    return () => paneVisibility.heardSince(socket, ticket);
  });
  const continuity = new SessionContinuity(inputs.claudeProcessStart);
  const windowDemands = new WindowDemands(inputs.nativeWindowSupported);
  const keyboardFocus = new KeyboardFocus(log, () =>
    watchedClients(windowDemands.sites(), (socket) =>
      paneVisibility.clientPanes(socket),
    ),
  );
  const barSelection: BarSelection = new BarSelection(
    () => ({
      focused: claudeInstances.focused(),
      instance: (pid) => claudeInstances.view(pid),
      keyboard: keyboardFocus.current(),
      sites: () => windowDemands.sites(),
      follows: (session) => windowDemands.get(session)?.kind === "follow",
      clientPanes: (socket) => paneVisibility.clientPanes(socket),
      taken: (site) => statuslineTakes.taken(site),
      requested: (pid) => continuity.requested(pid),
    }),
    log,
  );
  const windowFollowers: WindowFollowers = new WindowFollowers(
    log,
    windowDemands,
    paneVisibility,
    (session, command) => {
      const link = renderers.get(panelOf(session))?.link;
      if (link?.kind === "window") {
        if (command.kind === "layout" && command.placement === "inset")
          handoffs.arrive(session, "layout");
        link.configure(session, command);
      }
    },
    barSelection,
  );
  const displayBinding = new DisplayBinding<RendererName>(log, (name) => {
    const link = renderers.get(name)?.link;
    return link?.kind === "window" ? link : undefined;
  });
  // [LAW:single-enforcer] Only the followed session is attached, measured
  // and watched, on the renderer its panel belongs to, so display work does
  // not grow with the sessions open.
  // [LAW:one-source-of-truth] The one follower is the bound session's, so
  // what it watches names the session the display shows.
  const stopBindingDisplay = reaction(
    (): BoundDisplay<RendererName> | null => {
      const watching = windowFollowers.watching();
      return (
        watching && {
          renderer: panelOf(watching.session),
          session: watching.session,
          clients: watching.clients,
        }
      );
    },
    (target) => {
      handoffs.bind(target?.session ?? null);
      displayBinding.bind(target);
    },
    { equals: compareStructural, fireImmediately: true },
  );
  // [LAW:decomposition] Where the keyboard is matters while any WebKit
  // session renders, so a WebKit renderer a session renders on watches it:
  // the host's own while one renders there, else the first other. A renderer
  // no session renders on is suspended, and its helper with it.
  const ownWebkit = engineInstance(inputs.rendererName, "webkit");
  const stopChoosingKeyboardWatcher = reaction(
    () => {
      const rendering = new Set(
        [...routes.values(), ...warmRoutes.values()].map(({ name }) => name),
      );
      return (
        [ownWebkit, ...[...rendering].sort()].find(
          (name) =>
            rendering.has(name) && renderers.get(name)?.link.kind === "window",
        ) ?? null
      );
    },
    (name) => {
      const link = name === null ? undefined : renderers.get(name)?.link;
      keyboardFocus.watchedBy(
        name !== null && link?.kind === "window"
          ? { name, watch: link.watchKeyboard }
          : null,
      );
    },
    { fireImmediately: true },
  );
  // [LAW:one-source-of-truth] The servers the sessions' surfaces need, the
  // ones window followers lay out on among them, are observed whatever
  // changed their demand, so a server a bar can say is lost is one the host
  // observes. The reconcile runs on a later turn, since a demand changes
  // inside the work a reconcile drives.
  const stopObservingSurfaces = reaction(
    () => new Set(declaredSurfaces.servers().values()),
    () => clock.defer("tmux reconcile", () => reconcileTmux()),
    { equals: compareStructural },
  );
  // Why the host cannot observe the tmux server the session's surface needs,
  // "" while it can or the session needs none.
  const tmuxIssueOf = (session: SessionId): string => {
    const server = declaredSurfaces.servers().get(session);
    return server === undefined ? "" : paneVisibility.issue(server);
  };
  // [LAW:nothing-unseen] Which bars say a tmux server cannot be observed, and
  // when each stops: the loss itself is logged once per server.
  const stopLoggingTmuxIssues = logIssueChanges(
    log,
    "tmux",
    () =>
      new Map(
        [...declaredSurfaces.servers().keys()].map((sid) => [
          sid,
          tmuxIssueOf(sid),
        ]),
      ),
    "clear",
  );

  function reportSource(req: CheckedRenderRequest, incoming = false): void {
    if (collector.pendingPlacement(req.sighting.sessionId)) return;
    const pane = paneHint(req.hints.tmux);
    // [LAW:types-are-the-program] The claim is built once, as one value:
    // the session and the agent process that stands for it, its launch's when
    // candybar started it. Every agent meets the same bar — that process
    // standing in the pane's foreground — and no agent's record outranks
    // another agent's process. A sighting that names no process makes no
    // claim, and a parentPid the checkpoint refused is shown in the bar by
    // the refused-hints report.
    const claim: SourceClaim | null = launches.claimOf(
      req.sighting,
      req.hints.launchId,
    );
    if (pane && claim && interestedSources.has(paneKey(pane))) {
      clock.detach(`confirm source ${pane.pane}`, () =>
        authority.report(pane, claim),
      );
      if (incoming)
        declaredSurfaces.retryOnReport(pane, req.sighting.sessionId, () =>
          authority.verifies(pane, claim),
        );
    }
  }

  // `live` is a tmux server a statusline request just came from.
  function reconcileTmux(live?: string, changed?: CheckedRenderRequest): void {
    if (!serving()) return;
    const sources = new Map<string, TmuxHint>();
    for (const pane of physical.keys()) sources.set(paneKey(pane), pane);
    for (const sid of sessionsUsingTerminalPanes) {
      const latest = placementOf(sid);
      const pane = latest ? paneHint(latest.hints.tmux) : null;
      if (pane) sources.set(paneKey(pane), pane);
    }
    const previous = interestedSources;
    // A newer packet (including a shell that reports no pane) cannot withdraw
    // a confirmed or pending source while its session still asks for a pane.
    for (const [key, pane] of previous) {
      if (
        !sources.has(key) &&
        [
          ...authority.candidates(
            pane,
            paneVisibility.unavailable(pane.socket),
          ),
        ].some((sid) => sessionsUsingTerminalPanes.has(sid))
      )
        sources.set(key, pane);
    }
    interestedSources = sources;
    for (const [key, pane] of previous)
      if (!sources.has(key)) authority.release(pane);
    const sockets = new Set([...sources.values()].map((pane) => pane.socket));
    for (const req of frameFeeds.watchedRequests()) {
      const visible = placementOf(req.sighting.sessionId);
      const pane = visible && paneHint(visible.hints.tmux);
      if (pane) sockets.add(pane.socket);
    }
    for (const socket of declaredSurfaces.servers().values())
      sockets.add(socket);
    paneVisibility.reconcile(sockets, live);
    // A saved switch or a returning physical hello can arrive after the
    // render. Replay cached candidates only when their source gains interest.
    if ([...sources.keys()].some((key) => !previous.has(key))) {
      for (const req of frameFeeds.knownRequests()) {
        const pane = paneHint(req.hints.tmux);
        if (pane && !previous.has(paneKey(pane))) reportSource(req);
      }
    }
    const changedPane = changed ? paneHint(changed.hints.tmux) : null;
    if (changed && changedPane && previous.has(paneKey(changedPane)))
      reportSource(changed, true);
  }
  const binaryWatch = makeBinaryWatch({
    clock,
    targets: bundle.targets,
    intervalMs: 60 * 1000,
    stat: inputs.stat,
    replace:
      replace &&
      (async () => {
        const active = collector.liveSessions().map((live) => {
          const session = live.context.sighting.sessionId;
          const runtime = renderers.get(nameOf(session));
          if (!runtime) throw new Error(`missing renderer for ${session}`);
          return {
            bundle: runtime.bundleName,
            reported: runtime.reported,
            engine: runtime.engine,
            live,
          };
        });
        await replace(served, active);
      }),
    exit: () => exit(0),
    log,
  });

  // [LAW:single-enforcer] The host's one reader of every session's world. What
  // it hands in alone goes through the host's one path to the renderer, which
  // the parts below hold; a delivery is first asked for by an owner landing
  // after a request, so the parts exist by then.
  const collector = new Collector<CheckedRenderRequest>({
    owners: payloadProviders,
    commandsReady: (session) => {
      aggregate(session);
    },
    displays: ({ sessionId: session, agent }) => {
      // [LAW:one-source-of-truth] The strips the session's bar panes stand
      // in, read against the host's one observer of each tmux server.
      const stripRows = stripBound(
        declaredSurfaces.strips(session),
        (socket) => paneVisibility.geometry(socket),
        agentOf(agent).statuslineFooter,
      );
      const windowRows = windowFollowers.rows(session);
      return {
        windowIssue: windowFollowers.issue(session),
        tmuxIssue: tmuxIssueOf(session),
        ...(windowRows > 0 && { windowRows }),
        ...(inputs.nativeWindowSupported && { macKeyboard: true }),
        ...(windowFollowers.visible(session) && { windowShown: true }),
        ...(stripRows !== undefined && { stripRows }),
      };
    },
    daemon: () => daemonFaults.get(),
    destination: nameOf,
    clock,
    // A launched agent's session stays while its agent runs, silent or not.
    watched: (sessionId) =>
      inputs.viewing?.(sessionId) ||
      windowFollowers.visible(sessionId) ||
      frameFeeds.isWatched(sessionId) ||
      launches.holds(sessionId),
    deliver: (event) => {
      const { session } = event;
      // [LAW:single-enforcer] A world state goes to the renderer the collector
      // stamped on it. The renderer's slot reads the document through the
      // collector's reader; a throw there is the turn's failure, as any maker's is.
      if (event.kind === "world-state") {
        if (!serving()) return Promise.resolve();
        // [LAW:no-silent-failure] Renderers are never removed, so one the collector
        // stamped a delivery for must exist; a missing one is a broken invariant,
        // not a reason to send the world state somewhere else.
        const runtime = renderers.get(event.to);
        if (runtime === undefined)
          throw new Error(
            `no renderer ${event.to} to deliver the world state of session ${JSON.stringify(session)} to`,
          );
        return runtime.renderer.deliver(
          "world-state",
          () =>
            !serving()
              ? failureOf(new DaemonClosing("render"))
              : {
                  kind: "event",
                  event: { kind: "world-state", worldState: event.document() },
                },
          [],
        );
      }
      const route = routes.get(session);
      const runtime = renderers.get(nameOf(session)) ?? primary;
      // [LAW:single-enforcer] A retire reaches every renderer that holds the
      // session: a click goes to the renderer that drew its link, which need
      // not be the one its requests go to.
      const holders = new Set(
        [...renderers.values()].filter(({ stores }) => stores.holds(session)),
      ).add(runtime);
      return Promise.all(
        [...holders].map((holder) => retireFrom(holder, session, [])),
      ).finally(() => {
        if (routes.get(session) === route) {
          handoffs.end(session, "session ended");
          runInAction(() => {
            routes.delete(session);
            warmRoutes.delete(session);
          });
          bindingProbes.delete(session);
          suspendIfUnused(runtime);
        }
      });
    },
    log,
  });

  const checkouts = checkoutObservations(inputs.checkoutFiles, clock);
  const recovery = new RewriteRecovery(
    paths.state,
    inputs.writeConfigFile,
    restorationStanding,
  );
  const configDiscovery = new ConfigDiscovery({
    locations: locs,
    stateDir: paths.state,
    watchers: watcherRegistry,
    files: checkouts.discovery,
    clock,
    log,
    moved: (name, origins) => renderers.get(name)?.renderer.moved(origins),
    reloaded: (folders) => managedStorage.recheck(folders),
  });

  interface RendererRuntime {
    readonly bundleName: RendererName;
    readonly engine: RendererEngine;
    readonly reported: string;
    readonly entry: string;
    readonly stores: RendererStores;
    readonly link: RendererLink;
    readonly renderer: RendererHost;
  }
  const declared = new Map<
    RendererName,
    Pick<Subscriptions, "sources" | "lanes"> & {
      readonly managedFolders: ReadonlySet<string>;
    }
  >();
  const aggregate = (ready?: SessionId): void => {
    // [LAW:single-enforcer] Views close one renderer at a time after their
    // consumers close. Never republish the remaining views into that teardown.
    if (cancelling()) return;
    const sources: Record<SessionId, Subscriptions["sources"][SessionId]> = {};
    const lanes: Record<SessionId, Subscriptions["lanes"][SessionId]> = {};
    const surfaces: typeof lanes = {};
    const folders = new Set<string>();
    // [LAW:one-source-of-truth] A whole declaration only replaces its own
    // renderer's part. Shared providers see the current owner's demands.
    for (const [name, subscription] of declared) {
      for (const folder of subscription.managedFolders) folders.add(folder);
      for (const [id, values] of Object.entries(subscription.sources)) {
        const sid = id as SessionId;
        if (routes.get(sid)?.name !== name) continue;
        // The first poll selects a route before checkout yields a request.
        // Keep restored demand for the replay after its first context.
        if (warmRoutes.has(sid) && !collector.currentSession(sid)) continue;
        // [LAW:single-enforcer] A source read uses this renderer's admitted
        // folders. Another renderer holding the same path confers no access.
        sources[sid] = values.filter(
          (source) =>
            source.kind !== "plugin" ||
            subscription.managedFolders.has(source.folder),
        );
      }
      // A reconnecting feed must respect the selected lane immediately.
      // Only starting a panel or a tmux observation waits for delivery.
      for (const [id, values] of Object.entries(subscription.lanes)) {
        const sid = id as SessionId;
        if (routes.get(sid)?.name !== name) continue;
        lanes[sid] = values;
        if (collector.pendingPlacement(sid)?.previous !== null)
          surfaces[sid] = values;
      }
    }
    managedStorage.follow(folders);
    collector.subscribed({ sources });
    sessionsUsingTerminalPanes = new Set(
      (Object.keys(surfaces) as SessionId[]).filter(
        (sid) =>
          surfaces[sid]?.lane === "pane" || surfaces[sid]?.lane === "window",
      ),
    );
    declaredSurfaces.declare(surfaces);
    frameFeeds.switched(lanes);
    const req = ready && frameFeeds.latest(ready);
    reconcileTmux(
      req ? paneHint(req.hints.tmux)?.socket : undefined,
      req ?? undefined,
    );
  };

  // [LAW:single-enforcer] A session a renderer no longer draws, whyever: the
  // renderer lets go of it, its stored state included, in the retire's slot
  // (src/daemon/renderer-host.ts).
  const retireFrom = (
    runtime: RendererRuntime,
    session: SessionId,
    about: TurnRecord,
  ) => {
    runtime.renderer.forgetPolls(session);
    return runtime.renderer.deliver(
      "retire",
      () => ({ kind: "event", event: { kind: "retire", session } }),
      about,
    );
  };

  function prepareRenderer(
    name: RendererName,
    reported: string,
    entry: string,
    engine: RendererEngine = "node",
    bundleName: RendererName = name,
  ) {
    const stores = new RendererStores(name, sessionStores, {
      log,
      // [LAW:single-enforcer] Said on every bar as a store's dropped load is,
      // with the log line beside it.
      lost: (text) => {
        log("warn", text);
        storeLoads.occur({ file: `renderer ${name}'s writes`, text });
      },
      // Called only as a session is handed, which is after the collector is
      // built: nothing is handed before a renderer serves.
      handed: (session) => collector.handed(session),
    });
    // [LAW:one-source-of-truth] A renderer starts holding no session's
    // stored state: each is handed with the input that names it.
    const boot = (): RendererBoot => ({
      hostClock,
      settingsSchema: CURRENT_SETTINGS_SCHEMA,
      settingsReels: true,
      settingsTransactions: true,
      juicedStartup: true,
      locations: locs,
      region: inputs.region,
      memoryLimitBytes,
    });
    const prepared = inputs.renderer({
      name,
      entry,
      boot,
      recording: () => recordings?.generation(name),
      node: bundle.node,
    });
    return { name, bundleName, engine, reported, entry, stores, prepared };
  }

  const connectRenderer = ({
    name,
    bundleName,
    engine,
    reported,
    entry,
    stores,
    prepared,
  }: ReturnType<typeof prepareRenderer>): RendererRuntime => {
    const clicks = new Map<string, Promise<void>>();
    const panel: PanelPorts = {
      keyboard: (at) => keyboardFocus.heard(name, at),
      observed: (event) => windowFollowers.observed(event),
      unobserved: (clients) => windowFollowers.unobserved(clients),
      cleared: () => displayBinding.cleared(name),
      // [LAW:dataflow-not-control-flow] The display binding keeps one live
      // attachment per session, so whichever renderer reports one beginning or
      // ending, what the session's panel measured and presented no longer
      // stands: a switch ends, and moves the owner, before its panel detaches.
      reset(id) {
        const session = sessionIdOf(id);
        handoffs.lost(session, name);
        windowFollowers.reset(session);
      },
      geometry(event) {
        const session = sessionIdOf(event.session);
        if (panelOf(session) !== name) return;
        // A cold panel reports hidden while it locates its first viewer, and
        // a returning one reports hidden until it is ready: native keeps
        // covered between itself and its page. A visible panel that stops
        // presenting is lost; one waiting for its viewer is not.
        if (
          event.kind === "panelState" &&
          (event.state === "unavailable" ||
            (event.state !== "ready" && windowFollowers.visible(session)))
        )
          handoffs.lost(session, name);
        windowFollowers.geometry(session, event);
        if (event.kind === "panelState" && event.state === "ready")
          handoffs.arrive(session);
      },
      input(event, current) {
        const session = sessionIdOf(event.session);
        if (!current() || panelOf(session) !== name) return;
        if (event.kind === "attachedPresented")
          return handoffs.presented(session, event.presented.revision);
        if (event.kind === "handoffEnded")
          return handoffs.end(session, event.reason, event.seed);
        if (event.kind === "panelPointer") return;
        const previous = clicks.get(event.attachment) ?? Promise.resolve();
        const done = previous
          .then(async () => {
            if (!current() || panelOf(session) !== name) return;
            const href =
              event.kind === "attachedPress"
                ? handoffs.href(session, event.press)
                : nameOf(session) === name
                  ? publishLink(
                      lineOf(readDrawnLink)(event.target),
                      linkSigner,
                      { session, renderer: name },
                    )
                  : undefined;
            if (!href) return;
            if (isBarLink(href)) {
              const result = await tryClickViaDaemon({ host, clock }, href);
              if (result.kind !== "ok")
                throw new Error(describeFailure(result));
            } else {
              const url = new URL(href);
              const result = await launcher.launch({
                ...OWNER_CONTEXT,
                bin: "/usr/bin/open",
                args: ["-u", url.href],
                category: "click.open",
                timeoutMs: OPEN_URL_BOUND,
              });
              if (!result.ok && result.reason !== "rate-limited")
                throw new Error(whyFailed(result));
            }
            if (current()) windowFollowers.clickIssue(session, "");
          })
          .catch((error) => {
            if (current()) windowFollowers.clickIssue(session, String(error));
            log(
              "warn",
              `window sid=${JSON.stringify(session)} click failed: ${String(error)}`,
            );
          });
        clicks.set(event.attachment, done);
        clock.detach("window click " + session, async () => {
          await done;
          if (clicks.get(event.attachment) === done)
            clicks.delete(event.attachment);
        });
      },
    };
    const link = prepared.start({
      ...(engine === "webkit" ? { engine, panel } : { engine }),
      log,
      clock,
      // [LAW:no-ambient-temporal-coupling] Start heads this renderer's
      // mailbox and only rebuilds the sessions currently routed to it.
      start: async () => {
        if (!serving() && phase.kind !== "warming") return;
        const started = await renderer.start(() => {
          const viewers = frameFeeds.viewers();
          if (renderers.size === 1) frameFeeds.handed(viewers);
          return {
            kind: "event",
            event: {
              kind: "start",
              viewers: viewersOf(name, viewers),
              sessions:
                phase.kind === "warming"
                  ? phase.active
                      .filter(
                        (s) => s.bundle === bundleName && s.engine === engine,
                      )
                      .map((s) => s.live)
                  : collector
                      .liveSessions()
                      .filter(
                        ({ worldState }) => nameOf(worldState.session) === name,
                      ),
            },
          };
        }, [["why", "renderer-start"]]);
        if (started.kind === "threw") {
          frameFeeds.unknown();
          throw new CrossedFailure(started.failure);
        }
        // A start reaches only one renderer. A missed delivery to another
        // renderer stays owed until it has received the aggregate announcement.
        if (renderers.size > 1) frameFeeds.announce();
        if (engine === "webkit") {
          for (const [session, probe] of bindingProbes) {
            if (nameOf(session) !== name) continue;
            bindingProbes.delete(session);
            const node = renderers.get(probe.node);
            if (node) retireUnlessRouted(node, session);
          }
        }
      },
      ended: (event) => {
        renderer.forgetPolls(null);
        // [LAW:types-are-the-program] A later exit can have the same text and
        // instant as an earlier one, even as an old reply is still writing.
        frameFeeds.unavailable(
          (session) => nameOf(session) === name,
          event.text,
        );
        rendererEnded.hold({
          ...event,
          revision: (rendererEnded.event()?.revision ?? 0) + 1,
        });
        restateFaults();
      },
      wrote: (diagnostics) => renderer.wrote(diagnostics),
    });
    const renderer = rendererHost(
      name,
      clock,
      link.renderer,
      log,
      {
        subscribed: (subscriptions) => {
          const managedFolders = configDiscovery.admitManagedFolders(
            name,
            subscriptions.managedFolders,
            declared.get(name)?.managedFolders,
          );
          const prior = declared.get(name)?.lanes;
          declared.set(name, {
            sources: subscriptions.sources,
            managedFolders,
            lanes: subscriptions.lanes,
          });
          for (const [id, lane] of Object.entries(subscriptions.lanes)) {
            const session = id as SessionId;
            const route = routes.get(session);
            if (!route) continue;
            if (route.name === name)
              handoffs.selected(
                session,
                engineInstance(route.bundle, "webkit"),
                prior?.[session]?.lane,
                lane.lane,
              );
            const selected = lane.engine ?? "node";
            const probe = bindingProbes.get(session);
            if (
              route.name === name ||
              (probe?.ready &&
                probe.node === name &&
                route.bundle === name &&
                selected === "node")
            )
              changeEngine(session, route, selected);
          }
          if (phase.kind !== "warming") aggregate();
        },
        frames: (frames, settled) => {
          const routed = frames.filter((frame) => {
            if (nameOf(frame.session) === name) return true;
            settled(frame, false);
            return false;
          });
          frameFeeds.took(name, routed, settled);
        },
        stores,
        referenceSession: (session) => collector.referenceSession(session),
        recorded: () => {},
      },
      {
        turnTrace: inputs.turnTrace,
        threadCpuMs: engine === "webkit" ? inputs.threadCpuMs : undefined,
        authorizeRun: (request, captures) =>
          authorizeRun(linkSigner, request, captures),
        perform: (act, actsOn) => acts.perform(act, actsOn),
        stateDir: paths.state,
        configs: configDiscovery.forRenderer(name),
        home: locs.home,
        writeConfigFile: inputs.writeConfigFile,
        recovery,
        closing: cancelling,
        acknowledgeDisplayed,
        reported: storeReported,
        unheard: (text, fromEnvironment) => {
          // The unacknowledged text is included in the next warning.
          const prior = actFailed.event();
          actFailed.hold(
            environmentOutput(
              joinedEvent(prior, text, instant()),
              fromEnvironment === true ||
                (prior !== null &&
                  !prior.answered &&
                  isEnvironmentOutput(prior)),
            ),
          );
          restateFaults();
        },
        unclassified: (about, text) => unclassified.occur({ about, text }),
      },
    );
    // [LAW:one-source-of-truth] What moves the sessions it holds from outside this
    // renderer's turns is one more input in its mailbox, so it lands between
    // turns.
    stores.connect({
      configured: (session, text) => {
        renderer.forgetPolls(session);
        // A session-local selection is also a binding input. Its next probe
        // reloads the committed files even when the owner is unavailable.
        const probe = bindingProbes.get(session);
        if (probe && nameOf(session) === name) {
          probe.origin = null;
          probe.ready = false;
        }
        clock.detach(`renderer ${name} session config`, () =>
          renderer.deliver(
            "session-config",
            () => ({
              kind: "event",
              event: { kind: "session-config", session, text },
            }),
            [["why", "session-config"]],
          ),
        );
      },
      removed: (session) => {
        renderer.forgetPolls(session);
        clock.detach(`renderer ${name} session removed`, () =>
          renderer.deliver(
            "session-removed",
            () => ({
              kind: "event",
              event: { kind: "session-removed", session },
            }),
            [["why", "session-removed"]],
          ),
        );
      },
    });
    return { bundleName, engine, reported, entry, stores, link, renderer };
  };

  const primary = connectRenderer(primaryPrepared);
  renderers.set(inputs.rendererName, primary);

  // [LAW:no-ambient-temporal-coupling] Open views by the ordinary restart
  // path, without admitting requests or starting their sources or placement.
  // A command queues behind the entire start and rejects on start failure.
  async function warm(active: readonly WarmSession[]): Promise<void> {
    if (phase.kind !== "built") throw new DaemonClosing("serve");
    phase = { kind: "warming", active };
    for (const {
      bundle,
      reported,
      engine,
      live: { context },
    } of active) {
      // The primary always comes from this installation. A named worktree
      // keeps the bundle its client bound, including its Node peer.
      let node = renderers.get(bundle);
      if (!node) {
        node = connectRenderer(
          prepareRenderer(bundle, reported, canonicalEntry(bundle, reported)),
        );
        renderers.set(bundle, node);
      }
      const name = engineInstance(bundle, engine);
      if (!renderers.has(name))
        renderers.set(
          name,
          connectRenderer(
            prepareRenderer(name, node.reported, node.entry, engine, bundle),
          ),
        );
      runInAction(() =>
        warmRoutes.set(context.sighting.sessionId, {
          name,
          origin: originKey(context.requested),
        }),
      );
    }
    await Promise.all(
      [...renderers.values()].map(async ({ link, renderer }) => {
        link.serve();
        link.arm();
        await renderer.command({ kind: "stats" });
      }),
    );
  }

  // [LAW:effects-at-boundaries] Resolve and validate a worktree bundle here,
  // once on its admission, so a tick whose binding is spelled as admitted
  // only finds it.
  // [LAW:effects-at-boundaries] exception: a binding spelled otherwise is
  // resolved again, with the bound entry, on each request it arrives in,
  // because the primary renderer's entry is not spelled canonically.
  const canonicalEntry = (name: RendererName, bundlePath: string): string => {
    try {
      if (inputs.rendererEntryOf === undefined)
        throw new Error("this host has no process entry resolver");
      return inputs.rendererEntryOf(bundlePath);
    } catch (error) {
      throw new BadVerbArgs(
        `renderer ${name} bundle ${JSON.stringify(bundlePath)}: ${String(error)}`,
      );
    }
  };

  type Route = NonNullable<ReturnType<typeof routes.get>>;
  function runtimeNeeded(runtime: RendererRuntime) {
    return (
      runtime.engine === "node" ||
      [...warmRoutes.keys()].some(
        (id) => nameOf(id) === runtime.renderer.name,
      ) ||
      [...routes.values()].some((route) => route.name === runtime.renderer.name)
    );
  }
  function suspendIfUnused(runtime: RendererRuntime) {
    if (
      serving() &&
      !runtimeNeeded(runtime) &&
      !handoffs.using(runtime.renderer.name)
    ) {
      runtime.link.suspend();
    }
  }
  function retireUnlessRouted(runtime: RendererRuntime, session: SessionId) {
    const name = runtime.renderer.name;
    clock.detach(`renderer ${name} retire ${session}`, async () => {
      if (nameOf(session) === name) return;
      try {
        await retireFrom(runtime, session, [["why", "renderer-moved"]]);
      } finally {
        suspendIfUnused(runtime);
      }
    });
  }
  function routeTo(session: SessionId, next: Route): void {
    const former = routes.get(session);
    runInAction(() => routes.set(session, next));
    if (!former || former.name === next.name) return;
    aggregate();
    const previous = renderers.get(former.name);
    if (previous) retireUnlessRouted(previous, session);
    const probe = bindingProbes.get(session);
    bindingProbes.delete(session);
    const observer = probe && renderers.get(probe.node);
    if (observer && observer !== previous)
      retireUnlessRouted(observer, session);
    frameFeeds.unknown();
    frameFeeds.announce();
  }

  // A declaration arrives after the same turn's committed store writes. The
  // next owner reads those writes through the ordinary context/start handoff.
  function changeEngine(
    session: SessionId,
    route: Route,
    engine: RendererEngine,
  ): void {
    if (routes.get(session) !== route || !serving()) return;
    const name = engineInstance(route.bundle, engine);
    if (name === route.name) return;
    const source = renderers.get(route.name);
    if (!source) throw new Error(`missing current renderer ${route.name}`);
    let next = renderers.get(name);
    const fresh = next === undefined;
    if (!next) {
      next = connectRenderer(
        prepareRenderer(
          name,
          source.reported,
          source.entry,
          engine,
          route.bundle,
        ),
      );
      next.link.serve();
      renderers.set(name, next);
    }
    routeTo(session, { ...route, name });
    if (phase.kind === "armed") next.link.arm();
    if (!fresh) {
      const target = next;
      clock.detach(`renderer ${name} receives ${session}`, async () => {
        await target.renderer.answer("context", () => {
          const live = collector.currentSession(session);
          return live && nameOf(session) === name
            ? { kind: "event", event: { kind: "context", ...live } }
            : failureOf(new BadVerbArgs("session moved before engine handoff"));
        });
      });
    }
  }

  const rendererFor = (
    request: CheckedRenderRequest,
    environment: Environment,
    order: RequestId,
  ): RendererHost => {
    const session = request.sighting.sessionId;
    const route = routes.get(session);
    const asked = variableOf(environment, "CC_CANDYBAR_NAME");
    const client = request.hints.client;
    // A frames client can forward Claude Code's input itself. An explicit
    // name selects a renderer as on any statusline request; an unnamed
    // frames client continues drawing the session it is following.
    let name =
      client?.kind === "frames" && route !== undefined
        ? route.bundle
        : inputs.rendererName;
    if (asked.kind === "ok") {
      try {
        name = rendererNameOf(asked.value);
      } catch (error) {
        throw new BadVerbArgs(`CC_CANDYBAR_NAME: ${String(error)}`);
      }
    }
    if (route !== undefined && route.bundle !== name && route.order > order)
      throw new BadVerbArgs(
        `session ${session} has already moved to renderer ${route.name}`,
      );

    let target = renderers.get(name);
    const binding = asked?.kind === "ok" ? client?.bundle : undefined;
    if (target === undefined) {
      if (binding === undefined)
        throw new BadVerbArgs(
          `renderer ${name} needs a statusline client's bundle`,
        );
      target = connectRenderer(
        prepareRenderer(name, binding, canonicalEntry(name, binding)),
      );
      target.link.serve();
      renderers.set(name, target);
      if (phase.kind === "armed") target.link.arm();
    } else if (
      binding !== undefined &&
      binding !== target.reported &&
      binding !== target.entry &&
      canonicalEntry(name, binding) !== canonicalEntry(name, target.entry)
    ) {
      throw new BadVerbArgs(
        `renderer ${name} is bound to ${JSON.stringify(target.entry)}`,
      );
    }

    if (route === undefined || order >= route.order) {
      const hint = warmRoutes.get(session);
      const chosen =
        hint &&
        renderers.get(hint.name)?.bundleName === name &&
        originKey(request.requested) === hint.origin
          ? hint.name
          : name;
      const current = route?.bundle === name ? route.name : chosen;
      routeTo(session, { bundle: name, name: current, order });
      if (hint && current !== hint.name) {
        const previous = renderers.get(hint.name);
        if (previous) retireUnlessRouted(previous, session);
      }
      return (renderers.get(current) ?? target).renderer;
    }
    return (renderers.get(route.name) ?? target).renderer;
  };

  const parts: DaemonParts = {
    launches,
    relaunchSession: async (sid, pid, active) => {
      const latest = () => frameFeeds.latest(sid);
      const context = sessionBook.programContextOf(sid);
      if (!inputs.nativeWindowSupported)
        throw new BadVerbArgs("Juiced restarts Claude only on macOS");
      if (!context)
        throw new BadVerbArgs(
          "The session no longer reports a terminal that can restart Claude",
        );
      // [LAW:no-silent-failure] A missing window helper is a broken install,
      // and its error names the step that installs it.
      const keyboard = windowHelper(bundle.path);
      handoffs.resume(sid, nameOf(sid));
      try {
        await attachRelaunch({
          keyboard,
          sid,
          pid,
          latest,
          active: () => serving() && active(),
          bundle: attachBundleOf(
            inputs.rendererEntry ?? bundle.path,
            bundle.path,
          ),
          home: host.home,
          searchPath: context.environment.PATH,
          launcher,
          release: () =>
            launches.release(sid, {
              pid,
              launchId: latest()?.hints.launchId,
            }),
          launchId: randomUUID(),
          clock,
          alive: (pid) => inputs.probe.alive(pid),
          sourceEdges: tmuxSourceEdges,
          inTurn: (keys, act) => {
            switch (keys.kind) {
              case "pane":
                return acts.inPaneTurn(keys.hint, act);
              case "keyboard":
                return acts.inKeyboardTurn(act);
            }
          },
        });
      } catch (error) {
        handoffs.end(sid, "relaunch failed");
        throw error;
      }
    },
    feederStarted: readFeederRefusals,
    recordRenderer: (command) => {
      if (recordings === undefined)
        throw new BadVerbArgs("recording is unavailable on this host");
      return recordings.request(command, (name, operation) => {
        const runtime = renderers.get(name);
        return runtime === undefined
          ? operation()
          : runtime.renderer.recordingBoundary(() =>
              operation(() => runtime.link.restart()),
            );
      });
    },
    accountHome: inputs.accountHome,
    closing: cancelRenders.signal,
    home: host.home,
    launcher,
    log,
    clock,
    threadCpuMs: inputs.threadCpuMs,
    // [LAW:one-source-of-truth] The workspace displayed and the directory
    // used by Git have different selection rules and freshness windows.
    prepareCheckout: async (req) => {
      const [location, gitDirectory] = await Promise.all([
        checkouts.location(req.sighting.workspace.currentDir),
        payloadProviders.gitProvider.prepare(
          inputs.checkoutFiles,
          ...gitAt(req),
        ),
      ]);
      return { location, gitDirectory };
    },
    bundle: bundle.path,
    sourceDigest: bundle.digest,
    sessionBook,
    continuity,
    claudeInstances,
    claudeSocketLink:
      paths.linkedSocket === null
        ? NO_SOCKET_LINK
        : socketLink(paths.linkedSocket, log),
    // [LAW:locality-or-seam] The source's files are the session's own,
    // whichever renderer served it, and whether the target is new is the
    // host's hold, whichever renderer it is routed to.
    continueSession: (from, to) => sessionStores.continued(from, to),
    stats,
    saturation: new Saturation((reading) => saturated.occur(reading)),
    linkSigner,
    publishFrame,
    renderSightings,
    statedTroubles,
    pollMiss: (line) => misses.log("warn", line),
    watcherRegistry,
    refreshLedger,
    fileEvents,
    payloadProviders,
    runs,
    sourceRuns,
    frameFeeds,
    limits,
    collector,
    renderer: primary.renderer,
    renderers: rendererStates,
    // An outstanding poll still belongs to its owner after a route change
    // removes that owner from the active stats and memory inventory.
    rendererProcess: (name) =>
      renderers.get(name)?.link.process() ?? {
        kind: "not-running",
        why: "renderer retired",
      },
    // [LAW:single-enforcer] Only a render request binds or starts a bundle.
    rendererForClick: (name, session) => {
      const publisher = renderers.get(name);
      if (publisher === undefined)
        return failureOf(
          new RendererDown(
            `renderer ${name} has no statusline client's bundle`,
          ),
        );
      const route = routes.get(session);
      if (route?.bundle === publisher.bundleName && name !== route.name)
        return badRequest(
          `session ${session} switched from renderer ${name} to ${route.name}; use the currently displayed bar`,
        );
      return { kind: "host", host: publisher.renderer };
    },
    rendererFor,
    heldSite: siteOfRequest,
    statuslineTaken: (took) => {
      // [LAW:no-ambient-temporal-coupling] Which session a terminal's window
      // belongs to is its last take's, so a take that moves it redeclares the
      // windows now rather than at the session's next request.
      if (statuslineTakes.took(took)) declaredSurfaces.reported();
    },
    selectedAfterContext: async (session, first, turn, contextNotice, poll) => {
      const previous = renderers.get(first.name);
      const route = routes.get(session);
      if (!previous || !route || route.bundle !== previous.bundleName)
        return { host: first, configured: turn };
      // A new build or an edited config can already have declared a
      // different engine during preparation, before the first route existed.
      if (
        runInAction(() => warmRoutes.delete(session)) &&
        route.name === first.name &&
        turn.kind === "answered"
      ) {
        // An unchanged declaration isn't re-sent on the first context.
        // Subscribe now that this session has a real request and environment.
        aggregate();
        const lane = declared.get(first.name)?.lanes[session];
        if (lane) changeEngine(session, route, lane.engine ?? "node");
      }
      if (
        route.name === first.name &&
        previous.engine === "webkit" &&
        turn.kind === "threw" &&
        turn.failure.kind === "down"
      ) {
        const live = collector.currentSession(session);
        const node = renderers.get(route.bundle);
        if (node && live) {
          const origin = originKey(live.context.requested);
          const previousProbe = bindingProbes.get(session);
          if (
            previousProbe?.node !== route.bundle ||
            previousProbe.origin !== origin
          ) {
            const probe = { node: route.bundle, origin, ready: false };
            bindingProbes.set(session, probe);
            const result = await node.renderer.answer(
              "context",
              () => {
                const current = collector.currentSession(session);
                return current &&
                  bindingProbes.get(session) === probe &&
                  originKey(current.context.requested) === origin
                  ? { kind: "event", event: { kind: "context", ...current } }
                  : failureOf(
                      new BadVerbArgs(
                        "session moved before checking its engine",
                      ),
                    );
              },
              poll,
            );
            const currentRoute = routes.get(session);
            if (
              bindingProbes.get(session) === probe &&
              currentRoute?.name === first.name
            ) {
              if (result.kind === "threw" || result.configFailure)
                bindingProbes.delete(session);
              else {
                probe.ready = true;
                const lane = declared.get(probe.node)?.lanes[session];
                if (lane)
                  changeEngine(session, currentRoute, lane.engine ?? "node");
              }
            }
          }
        }
      }
      const host = renderers.get(nameOf(session))?.renderer ?? first;
      if (host === first) return { host, configured: turn };
      const configured = await host.answer(
        "context",
        () => {
          // An overlapping request may change both origin and stamp. Admit the
          // pair in the new owner's mailbox slot, while it still owns the route.
          if (!serving()) return failureOf(new DaemonClosing("render"));
          const live = collector.currentSession(session);
          return live && nameOf(session) === host.name
            ? { kind: "event", event: contextNotice(live) }
            : failureOf(new BadVerbArgs("session moved during engine handoff"));
        },
        poll,
      );
      return { host, configured };
    },
  };

  // [LAW:no-silent-failure] An edit made while file events went unheard is
  // found when they resume: every followed origin is discovered again, and
  // each one that moved gets its `config` turn. Every feed redraws when
  // delivery moves, so its row comes and goes on frames too.
  // [LAW:no-ambient-temporal-coupling] Every directory watch is judged against
  // the disk on the one period the daemon keeps time by: a folder replaced
  // beneath a renamed ancestor reports nothing to the handle bound to the old
  // one, and a directory the OS refused is heard again only by a retry.
  fileEvents.subscribe((notice) => {
    switch (notice.kind) {
      case "period":
        watcherRegistry.judge();
        return;
      case "caught-up":
        restateFaults();
        configDiscovery.again("events-resumed");
        return;
      case "moved":
        restateFaults();
        return;
    }
  });
  // [LAW:single-enforcer] All request-capable entry points share the same
  // admission phase. A subscription can race close after its wire admission.
  const admit = <T>(run: () => T, refuse: () => T): T =>
    serving() ? run() : refuse();
  const served: ServedDaemon = {
    // [LAW:one-source-of-truth] A request can be between its header and
    // body, or already answered with the renderer's receipt still pending.
    async drainForUpgrade(active, waitMs) {
      const until = timeoutSignal(clock, "upgrade timeout", waitMs);
      const idle = () =>
        stats.inFlight === 0 &&
        stats.unjudged() === 0 &&
        [...renderers.values()].every(({ renderer }) => {
          const { holder, queued } = renderer.stats();
          return holder === null && queued === 0;
        });
      // Flush pending clicks while polls still go to the current owner.
      // A new arrival during disk I/O keeps its place ahead of takeover.
      do {
        while (!idle()) await sleep(clock, "upgrade drain", 5, until);
        await Promise.all([sessionStores.flush(), sessionBook.flush()]);
        until.throwIfAborted();
      } while (!idle());
      for (const { live, engine, bundle } of active) {
        const route = routes.get(live.worldState.session);
        if (route && route.name !== engineInstance(bundle, engine))
          throw new Error("renderer selection changed during upgrade");
      }
    },
    acknowledgeDisplayed,
    stats,
    launcher,
    log,
    memoryLimitBytes,
    clock,
    exit,
    close,
    handle: (req, timedOut, accepted, clientLeft) =>
      admit(
        () => handleRequest(parts, req, timedOut, accepted, clientLeft),
        () =>
          refuseClosingInbound({ parts, accepted, timedOut, clientLeft }, req),
      ),
    reply: (req, timedOut, accepted, clientLeft) =>
      admit(
        () => replyTo({ parts, timedOut, accepted, clientLeft }, req),
        () =>
          refuseClosingReply({ parts, accepted, timedOut, clientLeft }, req),
      ),
    subscribe: (sessionId, subscriber) =>
      admit(
        () => {
          return frameFeeds.subscribe(sessionId, subscriber);
        },
        () => {
          log(
            "info",
            `feed sid=${JSON.stringify(sessionId)} refused lane=${subscriber.lane} daemon-closed`,
          );
          subscriber.refused(
            failedWith(new DaemonClosing("subscribe").message),
          );
          return () => {};
        },
      ),
    observeClaude: (observation, order, holder) =>
      admit(
        () => claudeInstances.take(observation, order, holder),
        () => ({
          kind: "refused",
          refusal: failedWith(new DaemonClosing("observe").message),
        }),
      ),
    enroll: (hello, stream) =>
      admit(
        () => declaredSurfaces.enroll(hello, stream),
        () => {
          stream.disconnect();
          return () => {};
        },
      ),
    written: (file) => watcherRegistry.written(file),
    rediscover: () =>
      admit(
        () => configDiscovery.again("asked"),
        () => {},
      ),
    arm() {
      if (!serving()) throw new DaemonClosing("arm");
      if (phase.kind === "armed") return;
      phase = { kind: "armed" };
      fileEvents.start(paths.watchProbe);
      binaryWatch.arm();
      limits.arm();
      for (const { link } of renderers.values()) link.arm();
    },
  };
  phase = { kind: "built" };

  function serve(): ServedDaemon {
    if (serving()) return served;
    const warmed = phase.kind === "warming";
    if (!warmed && phase.kind !== "built") throw new DaemonClosing("serve");
    const starting: DaemonPhase = { kind: "starting" };
    phase = starting;
    try {
      // [LAW:no-ambient-temporal-coupling] The recovery's journal is read
      // here, not at the first click, so a file left unrestored before a
      // restart stands on the first frame.
      storeReported([sessionBook.load(), ...recovery.load()]);
      // A refusal left while no daemon ran, or before this one restarted,
      // stands on the first frame. Read in the turn the bind is won
      // (server.ts), so a start whose telling found no daemon is read here.
      readFeederRefusals();
      if (currentPhase() !== starting) throw new DaemonClosing("serve");
      if (!warmed) primary.link.serve();
      if (currentPhase() !== starting) throw new DaemonClosing("serve");
      phase = { kind: "serving" };
      return served;
    } catch (error) {
      if (currentPhase() === starting) phase = { kind: "built" };
      throw error;
    }
  }

  function close(): Promise<DaemonClose> {
    if ("done" in phase) return phase.done;
    // [LAW:no-ambient-temporal-coupling] Publish the shared close before any
    // teardown step can call back into the daemon.
    const done: Promise<DaemonClose> = Promise.resolve().then(() =>
      tearDown(done),
    );
    phase = { kind: "draining", done };
    cancelRenders.abort(new DaemonClosing("render"));
    return done;
  }

  async function tearDown(done: Promise<DaemonClose>): Promise<DaemonClose> {
    const attached = [...renderers.values()];
    const draining: RendererHost[] = [];
    // [LAW:no-ambient-temporal-coupling] Stop new wakes and starts before
    // draining. The link's transition decides which renderers can still take
    // the journal and view pushes. Booting or down links have neither to close.
    await runTeardown(
      [
        // [LAW:no-ambient-temporal-coupling] Before any renderer's close
        // begins: a reading in flight across the close judges no renderer
        // taking the close's steps.
        ["limits disarm", () => limits.disarm()],
        ...attached.map(
          ({ renderer }): TeardownStep => [
            `${renderer.name} wakes close`,
            () => renderer.closeWake(),
          ],
        ),
        ...attached.map(
          ({ renderer, link }): TeardownStep => [
            `${renderer.name} close begins`,
            () => {
              if (link.beginClose() === "closing") draining.push(renderer);
            },
          ],
        ),
      ],
      log,
    );
    const rendererSteps = (
      kind: "close-journal" | "close-views",
    ): TeardownStep[] =>
      draining.map((renderer) => [
        `${renderer.name} ${kind}`,
        () => renderer.command({ kind }),
      ]);
    // The stores still flush after a close failed (runTeardown).
    const teardown: readonly TeardownStep[] = [
      // [LAW:no-ambient-temporal-coupling] In the mailbox's arrival order:
      // every click ahead of it lands whole, and none behind it begins.
      ...rendererSteps("close-journal"),
      ["statusline handoffs close", () => handoffs.close()],
      ["pane subscribers close", () => declaredSurfaces.close()],
      ["pane authority close", () => authority.close()],
      [
        "tmux observations close",
        () => {
          stopObservingSurfaces();
          stopLoggingTmuxIssues();
          paneVisibility.reconcile(new Set());
        },
      ],
      ["window followers close", () => windowFollowers.close()],
      ["bar selection close", () => barSelection.close()],
      ["keyboard watcher close", () => stopChoosingKeyboardWatcher()],
      ["keyboard focus close", () => keyboardFocus.close()],
      ["display binding close", () => stopBindingDisplay()],
      // [LAW:no-ambient-temporal-coupling] Nothing launches from here on, what
      // is in flight is terminated, whichever owner's work it was, and the
      // launcher's lifeline goes.
      [
        "launches abort",
        () => {
          phase = { kind: "closing", done };
          cancelWork.abort(new DaemonClosing("work"));
        },
      ],
      ["frameFeeds close", () => frameFeeds.close()],
      ["binaryWatch close", () => binaryWatch.close()],
      // Before the sources and the storage its states hold.
      ["collector close", () => collector.close()],
      // Before the views close: a `config` made after it finds its origin
      // let go, and hands the closed cache nothing.
      ["configDiscovery close", () => configDiscovery.close()],
      ...rendererSteps("close-views"),
      // Settles once its load in flight has ended, so a fold waiting on it
      // goes on before the stores close.
      ["pricing close", () => pricing.close()],
      // Fails the parses in flight, so a fold waiting on one ends before the
      // stores close, and no worker outlives the daemon.
      ["transcript parser close", () => transcriptParser.close()],
      ...payloadProviders.closes,
      ["runs close", () => runs.close()],
      // After the collector, which references every session's runs: its close
      // releases them first, so this close drops nothing still referenced.
      ["sourceRuns close", () => sourceRuns.close()],
      ["fileEvents close", () => fileEvents.close()],
      ["watcherRegistry close", () => watcherRegistry.closeAll()],
      // Last of the stores' writers: a run that ends in the teardown holds
      // its click error first.
      ...attached.map(
        ({ renderer, stores }): TeardownStep => [
          `${renderer.name} stores close`,
          () => stores.close(),
        ],
      ),
      ["session stores close", () => sessionStores.close()],
      ["sessionBook close", () => sessionBook.close()],
      // No file writer remains. A successor need not wait for the old
      // renderer processes and log streams to exit.
      ["release successor", () => inputs.storesClosed?.()],
      ["renderer recordings close", () => recordings?.close()],
      // [LAW:no-ambient-temporal-coupling] A closed daemon holds no events: a
      // throw from here on is logged as it comes, and each slot lets go as it
      // would at its hold's end, so a throw counted and not yet shown is
      // logged now.
      [
        "held events close",
        () => {
          clock.throws.close((reported) =>
            log("error", thrownText(reported).logged),
          );
          for (const slot of [
            launchPipes,
            rendererEnded,
            actFailed,
            taskThrows,
            storeLoads,
            unclassified,
            saturated,
          ])
            slot.dispose();
        },
      ],
      ...attached.map(
        ({ renderer, link }): TeardownStep => [
          `${renderer.name} renderer close`,
          () => link.close(),
        ],
      ),
      // [LAW:no-ambient-temporal-coupling] Last, after every step that can
      // end a render: its event is written once the connection says whether
      // its client took the answer (reply.ts), and the exit follows the
      // close, so the close ends once every counted render is judged.
      ["renders judged", rendersJudged],
      [
        "poll misses close",
        async () => {
          await misses.drained();
          misses.dispose();
        },
      ],
    ];
    await runTeardown(teardown, log);
    phase = { kind: "closed", done };
    return { settled: launcher.settled() };
  }

  async function rendersJudged(): Promise<void> {
    const waited = await waitWithin(
      "close renders judged",
      (signal) => stats.allJudged(signal),
      RENDERS_JUDGED_WITHIN_MS,
      clock,
      new AbortController().signal,
    );
    // [LAW:no-silent-failure] A render given up on writes no event, said by
    // count.
    if (waited.end !== "answered")
      log(
        "warn",
        `close: ${stats.unjudged()} render(s) not judged within ${RENDERS_JUDGED_WITHIN_MS}ms: their replies had not settled, and their events are written only if they settle before the exit`,
      );
  }

  return { launcher, log, close, serve, warm };
}
