import type { ProcessRequests } from "./process-requests.js";
import type { SelectedAfterContext } from "./statusline-answer.js";
import type { Saturation } from "./saturation.js";
import type { SessionBook } from "./session-book.js";
import type { Collector } from "./collector.js";
import type { LinkSigner } from "../click/link-signer.js";
import type { Timekeeper } from "../time.js";
import type { FileEventDelivery } from "./cache/file-events";
import type { WatcherRegistry } from "./cache/watchers";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import type { FrameFeeds } from "./frame-feed.js";
import type { LimitsHandle } from "./limits";
import type { PayloadProviders } from "./payload-providers";
import type { RenderSightings } from "./render-sightings";
import type { StatedTroubles } from "./stated-troubles";
import type { Runs } from "./runs.js";
import type { SourceRuns } from "./source-runs.js";
import type { RuntimeStats } from "./stats";
import type { RendererName } from "./foundations/renderer-name.js";
import type { RequestId } from "../renderer-interface/interface.js";
import type { Environment } from "./foundations/session-env.js";
import type { RendererHost } from "./renderer-host.js";
import type { RendererProcessState } from "./renderer-process.js";
import type { RecordingCommand } from "./foundations/recording-command.js";
import type { PublishFrame } from "./foundations/frame-publication.js";
import type { RefreshLedger } from "../utils/refresh-ledger";
import type { DaemonLogger } from "../utils/logger";
import type { Launcher } from "../proc/launcher";
import type { CheckoutLocation } from "../utils/git-root.js";
import type { Outcome } from "../utils/outcome.js";

import type { Continued, SessionContinuity } from "./session-continuity.js";
import type { ClaudeInstances } from "./claude-instances.js";
import type { SocketLink } from "./claude-socket-link.js";
import type { SessionId } from "./foundations/session-id.js";
import type { LaunchedSessions } from "./launched-sessions.js";
import type { Failure } from "./foundations/verb-error.js";
import type { Took } from "./statusline-takes.js";
import type { SiteHold } from "./print-sites.js";

// The renderer a signed link's click goes to, or why none takes it.
export type ClickTarget =
  | { readonly kind: "host"; readonly host: RendererHost }
  | Failure;

// [LAW:one-source-of-truth] What one daemon holds, built once by `createDaemon`
// (src/daemon/daemon.ts) and read by the request handling, which keeps none of
// its own.
export interface DaemonParts {
  readonly relaunchSession: (
    sid: SessionId,
    pid: number,
    active: () => boolean,
  ) => Promise<void>;
  readonly recordRenderer: (command: RecordingCommand) => Promise<string>;
  // A feeder's start left its outcome in its place's refusal file: read the
  // refusals again (feeder-refusals.ts).
  readonly feederStarted: () => void;
  readonly accountHome: () => string;
  // The user's home: the default Claude Code directory is under it.
  readonly home: string;
  readonly clock: Timekeeper;
  readonly threadCpuMs: () => number | null;
  readonly prepareCheckout: (req: CheckedRenderRequest) => Promise<{
    readonly location: Outcome<CheckoutLocation>;
    readonly gitDirectory: Outcome<string>;
  }>;
  readonly launcher: Launcher;
  readonly log: DaemonLogger;
  readonly pollMiss: (record: string) => void;
  readonly bundle: string;
  readonly sourceDigest: string | null;
  readonly sessionBook: SessionBook;
  // Which session each Claude Code process shows, so a new one finds the
  // session it continues.
  readonly continuity: SessionContinuity;
  // What each running Claude Code instance says of its focus and
  // conversation, as its cc-candybar plugin reports it.
  readonly claudeInstances: ClaudeInstances;
  // Where a session's plugin finds this daemon, placed from what the session
  // reported.
  readonly claudeSocketLink: SocketLink;
  // [LAW:single-enforcer] A session new to the host that continues another
  // starts from a copy of its source's files, made before any renderer is
  // handed it.
  readonly continueSession: (from: SessionId, to: SessionId) => Continued;
  readonly stats: RuntimeStats;
  // [LAW:single-enforcer] The one judge of whether statusline requests are
  // read too late for the bar to be answered in time, which every statusline
  // request's end tells.
  readonly saturation: Saturation;
  // What every click is opened with before any renderer sees it.
  readonly linkSigner: LinkSigner;
  readonly publishFrame: PublishFrame;
  readonly renderSightings: RenderSightings;
  // [LAW:single-enforcer] The one judge of whether a render's event is
  // written, by what the session's last event stated.
  readonly statedTroubles: StatedTroubles;
  readonly watcherRegistry: WatcherRegistry;
  readonly refreshLedger: RefreshLedger;
  readonly fileEvents: FileEventDelivery;
  readonly payloadProviders: PayloadProviders;
  readonly runs: Runs;
  // [LAW:single-enforcer] The daemon's one owner of every declared source's
  // runs, which the stats reply reads.
  readonly sourceRuns: SourceRuns;
  readonly displayRequest: (
    session: SessionId,
    pid?: number,
  ) => CheckedRenderRequest | null;
  readonly processRequests: ProcessRequests;
  readonly frameFeeds: FrameFeeds<CheckedRenderRequest>;
  readonly limits: LimitsHandle;
  // The host's one path to the main renderer (src/daemon/renderer-host.ts).
  readonly renderer: RendererHost;
  // Every renderer the host holds, each with where its memory is now: what
  // the stats reply draws one panel of each from.
  readonly renderers: () => ReadonlyArray<{
    readonly renderer: RendererHost;
    readonly process: RendererProcessState;
  }>;
  readonly rendererProcess: (name: RendererName) => RendererProcessState;
  readonly rendererForClick: (
    name: RendererName,
    session: SessionId,
  ) => ClickTarget;
  readonly selectedAfterContext: SelectedAfterContext;
  // [LAW:one-source-of-truth] Where a request's statusline rows print, held
  // once for the request: the same hold its window lane places from.
  readonly heldSite: (request: CheckedRenderRequest) => SiteHold;
  // Hears the answer a Claude Code client took, and the site it prints at.
  // [LAW:one-way-deps] The answer path reaches the take record only through
  // this seam: it imports the take's type, never the record or what reads it.
  readonly statuslineTaken: (took: Took) => void;
  // The renderer a statusline request is drawn by: the one its session is
  // routed to, or the one it names.
  readonly rendererFor: (
    request: CheckedRenderRequest,
    environment: Environment,
    order: RequestId,
  ) => RendererHost;
  // The daemon's admission close, which ends a render request's wait.
  readonly closing: AbortSignal;
  // [LAW:single-enforcer] The host's one reader of every session's world
  // (src/daemon/collector.ts).
  readonly collector: Collector<CheckedRenderRequest>;
  // [LAW:single-enforcer] The one owner of the agents candybar started, which
  // judges every report against them.
  readonly launches: LaunchedSessions;
}
