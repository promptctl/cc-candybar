import { dealOrigin } from "../renderer-interface/settings-transition.js";
import { originKey } from "../config-hint.js";
import { settingsFrame, shownGlobals } from "./settings-presentation.js";
import { settingSpelling } from "../config/dsl-types.js";
import { disclosureNest } from "../config/disclosure-nest.js";
import { perFamily } from "../config/globals-fields.js";
import { ANIMATION_SPEEDS } from "../themes/policy.js";
import { layerIdentities } from "../config/config-snapshot.js";
// One render of a session, a request's or a frame's, and what it records.

import { disposeSymbol } from "../utils/dispose-symbol.js";
import type { FileEventsWarning } from "../daemon/foundations/file-events-warnings";
import type { LifelineWarning } from "../proc/launcher";
import type { StoreUnsavedWarning } from "../daemon/foundations/stored-file";
import type { FeederRefusedWarning } from "../daemon/foundations/feeder-refused";
import { noFormAt, type UnknownAt } from "../renderer-interface/unknowns-in.js";
import { noFormFor } from "../renderer-interface/unknown.js";
import {
  DAEMON_EVENT_HOLD_S,
  eventHoldAt,
  eventExpiresAt,
  type DaemonEvent,
  type DaemonEventKind,
  type EventHold,
} from "../utils/event-hold.js";
import type { TakenRequest } from "./world-states.js";
import {
  refusedArgsError,
  refusedHintsError,
  type ClientHints,
} from "../daemon/foundations/protocol";
import { hookSectionsError } from "../daemon/foundations/hook-sections.js";
import { rateLimitsSeen } from "../daemon/foundations/sightings.js";
import { type SessionId } from "../daemon/foundations/session-id";
import type {
  EffectId,
  RendererDiagnostics,
} from "../renderer-interface/interface";
import type { TurnLog } from "./turn-log.js";
import { repoQuestions } from "../config/repo-question";
import {
  writableRoles,
  type CacheEntry,
  type RenderCache,
  type DslRenderState,
  type SessionReference,
  type SessionView,
} from "./render-cache";
import { DRAWS_BAR_ITSELF, roleOf } from "../daemon/foundations/sighting-roles";
import { partsOf } from "../dsl/parts.js";
import {
  drawDsl,
  type LocalDisplay,
  type SceneSample,
  type RenderWarning,
} from "../dsl/render.js";
import { partOf } from "../render/part.js";
import {
  printSite,
  prints,
  reserveStatusline,
} from "../render/printed-statusline.js";
import { frameDeadline } from "../render/frame-deadline.js";
import { standIn, transitions, type Frame } from "../render/frame.js";
import {
  renderOptionsOf,
  renderWidth,
  prFactOf,
  sourceFieldsOf,
  sourceSummaryOf,
  instantFacts,
} from "./render-payload.js";
import { type SessionSource } from "./session-source.js";
import { runInAction } from "mobx";
import type { WorldStates } from "./world-states.js";
import { startupViewOf } from "./terminal-startup.js";
import type { WindowPreview } from "../render/animations.js";
import { PACKAGE_VERSION } from "../version.js";
import { isPending } from "../utils/outcome.js";
import {
  drawnGlobals,
  inForceInputs,
  resolveEffectiveGlobals,
} from "../config/effective-globals.js";
import { withoutEffects, wornBy, type PassageFrame } from "../render/effect.js";
import { WINDOW_FPS } from "../render/encodings.js";
import {
  drawingCadence,
  drawingRenderer,
  visibleAnimationRenderer,
  feedsFact,
  runsEffects,
  type Drawing,
  type Lane,
  type LaneFeeds,
  type DeclaredLane,
} from "../config/lanes.js";
import type { Fault } from "../renderer-interface/noted-faults.js";
import { SESSION_FILES } from "../daemon/foundations/session-files.js";
import type { Trouble } from "../renderer-interface/trouble.js";
import type { Pointer } from "../click/gesture.js";
import { pointerFacts, surfaceOf } from "../render/pointer-facts.js";
import { inClickMode, rowsInClickMode } from "../render/click-mode-frame.js";
import {
  CLICK_MODE_KEY,
  HOVER_KEY,
  modeInForce,
  modeIsOpen,
} from "../config/click-mode.js";
import { LEVEL_KEY, viewHeld, viewLevelOf } from "../config/view-level.js";
import type { FeedDraw, Feeds } from "./feeds.js";
import { sampleFeedScene } from "./feed-scene.js";
import type { TurnTime } from "./turn-time.js";
import {
  CLICK_ERROR_HOLD_S,
  answeredClickError,
  clickErrorAt,
  type ClickErrorRecord,
} from "../daemon/foundations/click-error.js";
import { handedOffTo, laneHandoff } from "./lane-handoff.js";
import {
  aboutKind,
  aboutSubject,
  aboutText,
  type About,
} from "../config/about.js";
import { loadAbout } from "../config/loader/diagnostics.js";
import {
  collectDiagnostics,
  diagnosticCopies,
  type LeveledText,
  type SourcedText,
  diagnosticsProjection,
  handoffRows,
  type DiagnosticList,
  viewedIndex,
  viewerRowCap,
  diagnosticPanel,
  type DiagnosticGeometry,
} from "../render/diagnostics.js";
import { statuslineBound } from "../render/statusline-geometry.js";
import { agentOf } from "../agents/registry.js";
import { DIAGNOSTICS_VIEWING, PANEL_VIEWING } from "../config/door.js";
import {
  panelCopyKey,
  segmentPanel,
  viewedPanel,
} from "../render/panel-viewer.js";
import { debugTools } from "../config/debug-segments.js";
import { type Instant, type Readings } from "../utils/instant.js";
import {
  drawEvent,
  noteFacts,
  type RequestFacts,
} from "../daemon/foundations/request-event.js";

import type { SessionStateRW } from "../renderer-interface/session-state.js";
import {
  describeWarning,
  frameWarnings,
  warningsMoved,
} from "./render-warnings.js";
import type { Acceptance, FrameCandidate } from "./presented-frames.js";
import {
  renderFailure,
  rendererFailureOf,
} from "../daemon/foundations/verb-error.js";

// The renderer's own state, including the world state its views were handed.
export interface RendererParts {
  readonly display?: LocalDisplay;
  readonly hostClock?: string;
  readonly settingsAnimation?: boolean;
  readonly settingsTransactions?: boolean;
  // The turn's time, handed in by the host: no draw reads a clock.
  readonly time: TurnTime;
  readonly sessionState: SessionStateRW;
  readonly renderCache: RenderCache<SessionSource, TakenRequest>;
  readonly worldStates: WorldStates;
  // What the feeds know of who watches each session, which a request's
  // answer hands the bar to and shows the rate of.
  readonly feeds: Pick<Feeds, "following" | "feedsOf" | "overrunOf">;
  // What the daemon started this renderer with that its build has no form
  // for, at any depth of the boot.
  readonly unknownBoot: readonly UnknownAt[];
  // What of a session's config layer this build does not read
  // (src/config/session-config.ts).
  readonly sessionConfigProblems: (session: SessionId) => readonly string[];
}

// One frame of a subscribed session, drawn from its latest request at this
// instant, by the render a request gets. The host presents the bar or its
// statusline handoff, and the bar moves when its effects say it does.
// [LAW:parse-dont-validate] The request the session's view is declared with
// crossed the checkpoint when it arrived, so a frame draws by it without
// asking again. Null while the session has no view: a frame opens none.
// [LAW:nothing-unseen] A frame that throws carries the render event a throwing
// request writes, for the feed to log when that failure first shows; the
// feed summarizes the frames that render.
// [LAW:effects-at-boundaries] Synchronous by type: a frame reads every value
// as its owner stored it (the view's payload), so it performs no I/O and
// refreshes no source — the collector's triggers made those refreshes,
// and an event, never a frame, opened the view it draws.
export function windowFrame(
  parts: RendererParts & { readonly turnLog: TurnLog },
  session: SessionId,
  readings: Readings,
  pointer: Pointer,
): {
  frame: Frame;
  menu: string | null;
  startupSeed?: number;
  preview?: WindowPreview;
  sample?: SceneSample;
  commit(shown?: (events: readonly DaemonEvent[]) => void): RendererDiagnostics;
} | null {
  // [LAW:one-source-of-truth] Reference the same live session that terminal
  // turns draw. An attached WebKit view owns neither a copy nor a feed.
  return parts.time.during(readings, () => {
    using setup = setUpFrame(parts, session, readings, []);
    if (!setup) return null;
    const following = new Set(parts.feeds.following(session));
    following.add("window");
    const lanes = parts.feeds.feedsOf(session, readings.tick);
    const { drawn, candidate, sample, eventsShown, clickShown } = drawRender(
      parts,
      setup,
      { by: "feed", fps: WINDOW_FPS, surface: "window" },
      following,
      lanes,
      pointer,
      true,
    );
    const order = parts.renderCache.presentations.nextOrder();
    return {
      frame: drawn.body,
      menu: drawn.body.rows.some((row) => row.kind === "menu")
        ? disclosureNest(setup.state.config).destination((key) =>
            parts.sessionState.get(session, key),
          )
        : null,
      startupSeed:
        candidate.startup?.from.lane === "window" &&
        candidate.startup.event === "started"
          ? candidate.startup.from.seed
          : undefined,
      preview: drawn.preview,
      sample,
      // The panel accepts the frame between renderer turns. The receipt
      // owns its startup diagnostics and the tick of the frame it accepts.
      commit: (shown) =>
        parts.turnLog.during(() =>
          parts.time.during(readings, () => {
            const accepted = deliver(parts, { order, candidate, clickShown });
            if (accepted && eventsShown) shown?.(eventsShown);
            return {};
          }),
        ),
    };
  });
}

export function renderFrame(
  parts: RendererParts,
  sessionId: SessionId,
  fps: number,
  // The instant the frame is drawn for, and the tick of the turn drawing it.
  readings: Readings,
  // Which lanes follow the session and draw it now, and what each was sent
  // of late, as the feed knows them.
  following: ReadonlySet<Lane>,
  feeds: LaneFeeds,
  // What the follower that owns the session's pointer says of it, if one does.
  pointer: Pointer | null,
  prepare: PrepareDelivery,
  inputs?: symbol,
): FeedDraw | null {
  const facts: RequestFacts = [];
  try {
    using setup = setUpFrame(parts, sessionId, readings, facts);
    if (setup === null) return null;
    if (setup.view.source.facts().displays.windowShown)
      following = new Set([...following, "window" as const]);
    const { drawn, evaluated, cellBreaks, declared, candidate, eventsShown } =
      drawRender(
        parts,
        setup,
        { by: "feed", fps },
        following,
        feeds,
        pointer,
        inputs,
      );
    const bar = drawn.body;
    const statusline = statuslineOf(
      setup,
      drawn,
      handedOffTo(declared, following),
      parts.settingsTransactions,
    );
    const handoff = statusline === bar ? null : statusline;
    const receipt = prepare({
      order: parts.renderCache.presentations.nextOrder(),
      candidate,
      clickShown: null,
    });
    return {
      frame: {
        kind: "drawn",
        receipt,
        bar,
        handoff,
        ...(declared.lane === "statusline" &&
          prints(printSite(setup.req)) && {
            terminal: {
              transitions: statusline[transitions] === true,
              parts: statusline.rows.map((row) =>
                row.runs.map((run) => {
                  const part = partOf(run);
                  return part?.kind === "body"
                    ? { kind: part.kind, key: part.key }
                    : (part ?? null);
                }),
              ),
            },
          }),
        displayedEvents: eventsShown,
      },
      evaluated,
      cellBreaks,
      failure: null,
    };
  } catch (error) {
    const outcome = renderFailure(rendererFailureOf(error));
    const { level, line } = drawEvent("render", facts, outcome);
    return {
      frame: { kind: "failed", message: outcome.message },
      evaluated: 0,
      cellBreaks: 0,
      failure: { level, line: `frame ${line}` },
    };
  }
}

// The lane a session with a live view selects, by its committed settings. The
// draft can replace what the view draws while the host follows committed
// config.
export function viewLanes(
  parts: RendererParts,
  sessionId: SessionId,
  committed: {
    readonly settings: SessionStateRW;
    readonly state: DslRenderState;
  } | null,
) {
  const { renderCache } = parts;
  using reference = renderCache.referenceView(sessionId);
  if (reference === null) return null;
  // [LAW:effects-at-boundaries] Only the whole bar's committed settings
  // declare a live host surface. A draft changes the bar's preview until
  // Save lands, and a level view changes what is drawn, never which window,
  // pane or engine draws it: with no draft, the view's own resolution of the
  // whole bar, which its draw selects its lane by.
  const { source } = reference.view;
  const effective =
    committed === null
      ? source.wholeEffective()
      : resolveEffectiveGlobals(
          committed.state.config,
          (key) => committed.settings.get(sessionId, key),
          (preset) => committed.state.authoredRoots.has(preset),
        );
  return {
    declaration: source.declaredLaneOf(effective),
    animation: effective.switchAnimation,
  };
}

type TerminalSize = Pick<ClientHints, "termCols" | "termRows">;

// What a render of a checked request draws with, resolved once and referenced for
// the render: the state and the session's view of it, the globals it resolves
// under the session's picks, and what its payload reads. Disposing it releases
// the reference. `facts` is the render event's record, filled as each stage learns
// its part.
interface RenderSetup extends Disposable {
  readonly req: TakenRequest;
  // The instant the render is drawn for, and the tick of the turn drawing it.
  readonly readings: Readings;
  readonly facts: RequestFacts;
  readonly sessionId: SessionId;
  readonly entry: CacheEntry;
  readonly state: DslRenderState;
  readonly view: SessionView<SessionSource>;
  readonly hintsError: string | null;
  readonly terminal?: TerminalSize;
}

// What a render notes of the context it draws by.
export function contextFacts(req: TakenRequest, facts: RequestFacts): void {
  noteFacts(facts, { sid: req.sighting.sessionId });
  const { hints } = req;
  noteFacts(facts, {
    termCols: String(hints.termCols ?? "?"),
    termRows: String(hints.termRows ?? "?"),
    refused: req.refusedHints.map((r) => r.hint).join(",") || "-",
    badArgs: req.refusedArgs.map((r) => `${r.arg}:${r.why}`).join(",") || "-",
    // [LAW:nothing-unseen] Which agent the checkpoint read the payload as,
    // and why: a payload no profile claims and that names no agent is
    // Claude Code's by default, which `agentBy` tells apart from a match.
    agent: req.sighting.agent,
    agentBy: req.agentChosenBy,
    // Which program drew this bar (src/client-hint.ts); `unreported` for a
    // client that could not name its bundle.
    client: hints.client?.kind ?? "unreported",
    // What the sighting recorded of the rate-limit windows — the fact the
    // statusline diagnostics retain (RenderSightings).
    rateLimits: rateLimitsSeen(req.sections),
  });
}

// The error message for the hints the host's checkpoint refused.
//
// The host combined the live terminal observations with facts from the
// session's environment. The renderer sees the resulting hints.
const hintsErrorOf = (req: TakenRequest): string | null =>
  refusedHintsError(req.refusedHints);

// The session's view opened at the context, and let go: what a `context`
// waits for its origin's config to do.
export function openSession(parts: RendererParts, session: SessionId): void {
  referenceSessionAt(parts, parts.worldStates.requestOf(session))[
    disposeSymbol
  ]();
}

// [LAW:single-enforcer] A `retire` turn: the session's world state goes, and
// its view closes. The document goes first, before anything can throw, so the
// turn keeps the retire's contract (src/renderer-interface/interface.ts) however it
// ends; one action holds both, so the view's change reaction, stopped by the
// closing, never runs over the document gone.
export function retireSession(
  parts: Pick<RendererParts, "worldStates"> & {
    readonly renderCache: Pick<RendererParts["renderCache"], "retireSession">;
  },
  session: SessionId,
): void {
  runInAction(() => {
    parts.worldStates.drop(session);
    parts.renderCache.retireSession(session);
  });
}

// [LAW:single-enforcer] The one way a session's view is referenced at a context:
// opened, or kept and refreshed, at the origin the context names. A
// `context` turn opens it ahead of the request. If the cache evicts the
// view before the request draws, the request can open it again at the live context.
function referenceSessionAt(
  parts: RendererParts,
  req: TakenRequest,
): SessionReference<SessionSource, TakenRequest> {
  // [LAW:one-source-of-truth] The explicit config path has two spellings and
  // ONE precedence: the `--config` flag over the client's `CC_CANDYBAR_CONFIG`
  // hint (checkRenderRequest). Both are client facts; the daemon's own env is
  // never consulted.
  return parts.renderCache.referenceSession(req.requested, req);
}

export function setUpRender(
  parts: RendererParts,
  req: TakenRequest,
  readings: Readings,
  facts: RequestFacts,
  terminal?: TerminalSize,
): RenderSetup {
  // [LAW:no-ambient-temporal-coupling] Held, not fetched: `state`, and the
  // session's `view` of it, are what this render resolves its payload from and
  // draws with after the payload await below. An eviction, a reload, or the
  // session's own render from another entry meanwhile retires them, and the
  // cache disposes them when this reference is released — never under the render.
  // The setup owns the reference from here: a throw before it is returned releases
  // it, and the setup releases it on every exit of the render that disposes
  // it. Its facts and its world state came with its `context`.
  const hintsError = hintsErrorOf(req);
  const reference = referenceSessionAt(parts, req);
  return setUpDraw(
    parts,
    reference,
    req,
    hintsError,
    readings,
    facts,
    terminal,
  );
}

// [LAW:effects-at-boundaries] A frame's setup: the session's view as it finds
// it, drawn by the request the view is declared with, or null while the
// session has no view. It opens nothing (`referenceView`).
function setUpFrame(
  parts: RendererParts,
  sessionId: SessionId,
  readings: Readings,
  facts: RequestFacts,
): RenderSetup | null {
  const { renderCache } = parts;
  const reference = renderCache.referenceView(sessionId);
  if (reference === null) {
    // [LAW:no-silent-failure] A view that failed to open draws its error, as
    // the render that threw it did, never the last bar the feed pushed.
    const failed = renderCache.openFailure(sessionId);
    if (failed !== null) throw failed.error;
    return null;
  }
  // [LAW:no-ambient-temporal-coupling] Every read after the reference is taken
  // releases it on a throw, the view's request included.
  let req: TakenRequest;
  let hintsError: string | null;
  try {
    req = reference.view.facts();
    contextFacts(req, facts);
    hintsError = hintsErrorOf(req);
  } catch (e) {
    reference[disposeSymbol]();
    throw e;
  }
  return setUpDraw(parts, reference, req, hintsError, readings, facts);
}

// The setup over a referenced view, which owns the reference from here: a throw before
// it is returned releases it.
function setUpDraw(
  parts: RendererParts,
  reference: SessionReference<SessionSource, TakenRequest>,
  req: TakenRequest,
  hintsError: string | null,
  readings: Readings,
  facts: RequestFacts,
  terminal?: TerminalSize,
): RenderSetup {
  try {
    const { entry, state, view } = reference;
    // The instant the bar is drawn for, which a `context` turn, made before
    // the request's draw, cannot say.
    noteFacts(facts, { at: readings.at.toFixed(3) });
    // [LAW:dataflow-not-control-flow] One composition every render: the
    // entry always holds a renderable state (the bundled default until a
    // config loads — src/renderer/render-cache.ts), so body = drawDsl(state)
    // and output = diagnostics + body, with no "did the config load" branch.
    return {
      req,
      readings,
      facts,
      sessionId: req.sighting.sessionId,
      entry,
      state,
      view,
      hintsError,
      terminal,
      [disposeSymbol]: () => reference[disposeSymbol](),
    };
  } catch (e) {
    reference[disposeSymbol]();
    throw e;
  }
}

// [LAW:one-source-of-truth] The one draw of a render, a request's or a
// frame's: synchronous, so between its payload's values and its bytes nothing
// is awaited and nothing refreshed. Returns the bar at the setup's instant. A
// throw is the caller's to record.
export function drawRender(
  parts: RendererParts,
  setup: RenderSetup,
  drawing: Drawing,
  // Which lanes follow the session and draw it now, as the feed knows them.
  following: ReadonlySet<Lane>,
  // What each lane following the session was sent of late, as the bar's rate
  // cell shows it.
  feeds: LaneFeeds,
  // The pointer of the follower that owns the session's, which only a fed bar has:
  // the request path draws for no pointer of its own.
  pointer: Pointer | null,
  retainScene: boolean | symbol = false,
): {
  sample?: SceneSample;
  pollUntil?: number;
  drawn: DrawnBar;
  evaluated: number;
  cellBreaks: number;
  clickShown: ClickErrorRecord | null;
  // The daemon's events this draw showed (each pipe event, the last
  // renderer's end, an act that failed, a task that threw), which an answer
  // carrying them marks answered.
  eventsShown: readonly DaemonEvent[] | undefined;
  // The lane the session's renderer selects, as drawn.
  declared: DeclaredLane;
  candidate: FrameCandidate;
  // What the frame met that went wrong, whole.
  trouble: Trouble;
} {
  const {
    sessionState,
    renderCache: { presentations },
  } = parts;
  const { req, readings, facts, sessionId, entry, state, view, hintsError } =
    setup;
  const { at } = readings;
  // [LAW:one-source-of-truth] When the idle period of the menus the session's
  // last draw showed began, on this draw's wall: what its flash is drawn from.
  // Debug stays open between tools, even when Animation is collapsed.
  const debug = debugTools((key) => sessionState.get(sessionId, key));
  const idle = debug.open
    ? null
    : presentations.menuIdle.period(sessionId, readings);
  const idleSince = idle?.wall ?? null;
  // [LAW:no-ambient-temporal-coupling] The picks this draw settles in its own
  // turn, the one its slots and payload are read in: a pick that moved during
  // a request is drawn as one snapshot of the new one.
  // [LAW:one-source-of-truth] Every globals field as the session's view
  // resolved it (src/renderer/session-source.ts) — the same struct its
  // payload's `*.effective` fields (what a trigger label says) are read
  // from, and renderOpts below (what actually renders). One resolution, two
  // readers, so a label can never disagree with the bar. The precedence
  // the resolver applies, and why each rung sits where it does, lives
  // with the chain (resolveEffectiveGlobals, and src/config/presets.ts).
  // [LAW:one-source-of-truth] The payload, the globals and the document are
  // derived from the context and the world state the renderer took together.
  // A request's own terminal size is a presentation input; action targets
  // and source readings stay tied to the session's live context.
  const payload = view.source.payload();
  const settled = view.source.effective();
  const failure = view.source.failure();
  const document = view.source.facts();
  // [LAW:one-source-of-truth] The lane the session's renderer selects, by
  // the whole bar: a level view changes what is drawn, never which engine
  // draws it, so the host's surface (`viewLanes`) and the draw agree.
  const declared = view.source.declaredLane();
  const drawnBy = drawingRenderer(declared, following);
  const runs = runsEffects(drawing, drawnBy);
  // [LAW:one-source-of-truth] Reels can change paint, never the rate
  // advancing their own clock or the .effective value a click will edit.
  const current = drawnGlobals(settled, drawnBy);
  const transition =
    current.transitions && parts.settingsAnimation !== false
      ? view.source.transition()
      : null;
  const origin = originKey(entry.origin);
  const record =
    transition?.session?.origin === origin ? transition.session : null;
  const deal =
    transition?.deal?.origin === dealOrigin(origin, parts.hostClock)
      ? transition.deal
      : null;
  const held = presentations.effects(sessionId, record?.clock);
  const clock = held.clockAt(at, ANIMATION_SPEEDS[current.animationSpeed]);
  const shown =
    (record || deal) &&
    settingsFrame(
      state.config,
      { session: record, deal },
      clock.timeline,
      readings,
      view.source.settingValues,
    );
  const effective = shown
    ? shownGlobals(settled, shown.shown, () =>
        resolveEffectiveGlobals(
          state.config,
          (key) => shown.shown.get(key) ?? sessionState.get(sessionId, key),
          (preset) => state.authoredRoots.has(preset),
        ),
      )
    : settled;
  // Shown globals exist only for a passing setting. A normal frame uses
  // the same resolution for the clock, its projections and the walk.
  const worn =
    effective === settled ? current : drawnGlobals(effective, drawnBy);
  const configAccess = view.configAccess();
  noteFacts(facts, {
    renderer: effective.renderer,
    // [LAW:nothing-unseen] Whether the session's agent shows its statusline,
    // which decides whether its renderer can be one drawing on it.
    statusline: String(payload.displays.statusline),
    // [LAW:nothing-unseen] The renderer drawing the session, whose speed the
    // animation clock runs at: the chosen one only while its lane draws.
    drawnBy,
    ...perFamily((name) => settingSpelling(worn[name])),
    // Whether the draw ran the session's effects, which only the surface the
    // bar moves on does.
    runsEffects: String(runs),
    // Whether an attach launcher follows the session, which decides whether
    // the juiced statusline can be chosen.
    attached: String(payload.displays.attached),
    // The preset the session's settings resolve to, which the draw uses.
    preset: effective.preset,
  });
  const { terminal } = setup;
  const width =
    terminal === undefined
      ? payload.term.cols
      : renderWidth(terminal, view.source.sighting());
  // [LAW:one-source-of-truth] One bound for every surface: the rows the
  // session's agent shows of a statusline in the client's terminal, or, while
  // the session's strips bound the bar, the rows they leave it, which hold
  // still as a strip grows and shrinks.
  const bound = statuslineBound(
    agentOf(view.source.sighting().agent).statuslineFooter,
    terminal === undefined ? view.source.hints().termRows : terminal.termRows,
    document.displays.stripRows,
  );
  const rows = viewerRowCap(bound);
  // [LAW:nothing-unseen] The rows the viewer may draw beside its width, and
  // the strips' rows that set them while strips bound the bar, so a viewer
  // cut short reads off its draw.
  noteFacts(facts, {
    width: String(width),
    rows: String(rows),
    strips: String(document.displays.stripRows ?? "-"),
  });
  // [LAW:no-ambient-temporal-coupling] The click error dispatch held for this
  // session, at this draw's instant and for whom it draws: shown by every
  // render inside its hold, and past it by a request until an answer has
  // carried it.
  const clickHold = clickErrorAt(sessionState, sessionId, at, drawing.by);
  const clickShown =
    clickHold.kind === "held" || clickHold.kind === "owed"
      ? clickHold.error
      : null;
  // [LAW:single-enforcer] Each repository awaiting the user's answer asks,
  // in every session drawn from the entry, until one of them answers.
  const questions = repoQuestions(entry.revision.snapshot.repo, sessionId);
  // What a load or a request could not honour: each its own message. A
  // request's refusal, its hints' and a click's are about exactly what their
  // text says, and an absent report is no message.
  const said = (
    kind: DrawErrorKind,
    text: string | null | undefined,
  ): readonly DrawError[] =>
    text == null ? [] : [{ about: aboutText(kind, text), text, copy: text }];
  const { daemon } = document;
  // [LAW:no-ambient-temporal-coupling] The daemon's events at this draw's
  // instant and for whom it draws, by the same event hold as the click error.
  const daemonEvents = daemonEventsAt(daemon.held, at, drawing.by);
  const threw = daemonEvents.filter(atLevel("error"));
  const errors: readonly DrawError[] = [
    ...said("refused-args", refusedArgsError(req.refusedArgs)),
    ...said("hints", hintsError),
    ...said("hook", hookSectionsError(req.sections)),
    // A load's error is about the session's config, and a drop about the file
    // that wrote it, so their text may change under an open viewer (an issue
    // fixed) without becoming another message. A drop copies the prompt that
    // fixes it.
    ...(configAccess.kind === "unavailable"
      ? [
          {
            about: aboutKind("load"),
            text: configAccess.error,
            copy: configAccess.error,
          },
        ]
      : []),
    // A file the load left out, about that file: the bar draws the others.
    // A file the host cannot read now is named too when the state drawn
    // predates it (an edit's draft holds the files it was opened over).
    // [LAW:no-silent-failure] While the latest load threw before judging any
    // file, which files are broken is unknown: the bar shows that defect
    // (above), and no list from an earlier load stands in for it.
    ...(configAccess.kind === "available"
      ? [
          // [LAW:one-source-of-truth] What the host reads now wins over
          // what the drawn load read, which a draft can predate.
          ...configAccess.unreadable,
          ...state.broken.filter(
            ({ file }) => !configAccess.unreadable.some((u) => u.file === file),
          ),
        ]
      : []
    ).map(
      ({ file, message }): DrawError => ({
        about: aboutSubject("broken", file),
        text: message,
        copy: message,
      }),
    ),
    ...state.dropped.map(
      (e): DrawError => ({
        about: aboutSubject("dropped", e.file),
        text: e.message,
        copy: e.prompt,
      }),
    ),
    ...said("click", clickShown?.text),
    // [LAW:no-silent-failure] A daemon task that threw is a fault in the
    // daemon, an error on every bar. Each task is one message about itself,
    // however often it threw.
    ...threw.map(
      ({ shown }): DrawError => ({
        about: aboutSubject("task-threw", shown.about),
        text: shown.event.text,
        copy: shown.event.text,
      }),
    ),
  ];
  // [LAW:no-silent-failure] What a renderer wrote that this daemon cannot
  // tell the severity of, on every bar. Each subject is one message.
  const unclassified = daemonEvents
    .filter(atLevel("unclassified"))
    .map(({ shown }) => ({
      about: aboutSubject(shown.kind, shown.about),
      text: shown.event.text,
      copy: shown.event.text,
    }));
  // Show whether config edits reach the daemon and whether launched processes
  // exit with it, alongside watch faults and warnings from loading this config.
  // [LAW:no-silent-failure] A config whose link chain the host's watch cannot
  // walk, or whose folder the OS will not watch, may miss an edit: the bar
  // says so, as discovery found it. A stall is no reason of this watch's: it
  // has the bar's own row.
  const configWatch = entry.revision.snapshot.watch;
  // [LAW:one-source-of-truth] Acknowledgement comes from world state. The
  // warning's display hold still runs after the host has confirmed it.
  const eventsShown: readonly DaemonEvent[] = daemonEvents
    .map(({ shown }) => shown)
    .filter(({ event }) => !event.answered);
  const daemonWarnings = daemonEvents.filter(atLevel("warning")).map(
    ({ shown, hold }): Standing<DaemonEventWarning> => ({
      warning: { kind: shown.kind, message: shown.event.text, hold },
      about: aboutSubject(shown.kind, shown.about),
    }),
  );
  const lagMs = parts.feeds.overrunOf(sessionId, readings.tick);
  const standing: readonly Standing[] = [
    ...(lagMs === null
      ? []
      : [
          alone({
            kind: "feed-lag",
            message: `Terminal animation fell behind. A scheduled draw was ${lagMs} ms late.`,
          }),
        ]),
    // Why the host cannot observe the tmux server the session's lane needs,
    // pane or window, comes before the window's own reason, as the menu's one
    // reason for the WebKit window puts it (src/config/lanes.ts).
    ...(document.displays.tmuxIssue !== ""
      ? [alone({ kind: "tmux", message: document.displays.tmuxIssue })]
      : []),
    ...(document.displays.windowIssue !== ""
      ? [alone({ kind: "window", message: document.displays.windowIssue })]
      : []),
    ...daemon.fileEvents.map(alone),
    ...(daemon.launcher === null ? [] : [alone(daemon.launcher)]),
    ...daemon.unsaved.map(
      (warning): Standing => ({
        warning,
        about: aboutSubject(warning.kind, warning.file),
      }),
    ),
    // [LAW:no-silent-failure] A feeder's place whose latest start was
    // refused draws no bar of its own, so every other bar says it.
    ...daemon.feeders.map(
      (warning): Standing => ({
        warning,
        about: aboutSubject(warning.kind, warning.file),
      }),
    ),
    ...daemonWarnings,
    ...(configWatch === null
      ? []
      : [alone({ kind: "config-watch", message: configWatch })]),
    // [LAW:one-source-of-truth] A load's warnings arrive about what their
    // producer knew, so fixing one leaves another's identity put whatever
    // its words (a line number) become.
    ...entry.lastWarnings.map(
      ({ subject, message }): Standing => ({
        warning: { kind: "load", message },
        about: loadAbout(subject),
      }),
    ),
    // [LAW:no-silent-failure] A turn that could not be stamped leaves the bar
    // drawn from the last one that was, so the bar says it is behind.
    ...(failure === null
      ? []
      : [
          alone({
            kind: "facts",
            message: `the bar is drawn from the last facts that were read; the next could not be stamped: ${failure}`,
          }),
        ]),
    // [LAW:no-silent-failure] What the daemon started this renderer with
    // that it cannot honour, on every bar it draws. Each item is one
    // message.
    ...parts.unknownBoot.map(
      (unknown): Standing => ({
        warning: {
          kind: "unknown-boot",
          message: `${noFormAt("renderer")(unknown)}; run a renderer of the daemon's build`,
        },
        about: aboutSubject(
          "unknown-boot",
          `${unknown.where}:${unknown.named}`,
        ),
      }),
    ),
    // [LAW:no-silent-failure] What the session's own config layer holds
    // that is not read decides nothing, so its bar says which and where, for
    // as long as the file holds it. Each is one message.
    ...[
      ...parts.sessionConfigProblems(sessionId),
      ...state.placementProblems(sessionId),
    ].map(
      (problem): Standing => ({
        warning: {
          kind: "session-config",
          message: `this session's config (${sessionConfigName(sessionId)} in the state directory): ${problem}`,
        },
        about: aboutSubject("session-config", problem),
      }),
    ),
    // [LAW:no-silent-failure] A kind of source the daemon has no read for
    // reads nothing for as long as it is asked. Each kind is one message.
    ...document.unknownReads.map(
      (kind): Standing => ({
        warning: {
          kind: "unknown-read",
          message: `${noFormFor("daemon", "subscription", kind)}, so none is read; run a daemon of this renderer's build`,
        },
        about: aboutSubject("unknown-read", kind),
      }),
    ),
  ];
  // [LAW:one-source-of-truth] ONE list per draw, built before it: the door's
  // indicator reads it as the `diagnostics` projection and the viewer pages
  // the same object, so the two cannot disagree within a frame. Walk warnings
  // come from the session's accepted frame on this surface and the other
  // surface's accepted frame on the same config.
  const config = presentations.configOf(state.config);
  const target = view.presentationTargets[drawing.by];
  const plainTexts: readonly LeveledText[] = [
    ...errors.map((error) => ({ ...error, level: "error" as const })),
    ...unclassified.map((said) => ({
      ...said,
      level: "unclassified" as const,
    })),
    ...standing.map(({ about, warning }) => ({
      level: "warning" as const,
      about,
      text: warning.message,
      copy: warning.message,
    })),
    // A render warning is about its whole description.
    ...presentations
      .warnings(sessionId, drawing.by, config)
      .map(({ key, warning }) => ({
        level: "warning" as const,
        about: aboutText(warning.kind, key),
        text: warning.message,
        copy: warning.message,
      })),
  ];
  const diagnostics = collectDiagnostics(
    sessionId,
    drawing.by,
    plainTexts,
    questions,
  );
  // [LAW:one-source-of-truth] The mode this draw is in, once: the session's,
  // unless the surface of the follower that owns the pointer (a link's, with none)
  // delivers its gesture itself. Hover, the frame's links and whether the idle
  // clock runs all read this one value; the idle close resets the session's
  // own, which is what a lane that does not deliver the gesture reads.
  const mode = modeInForce(
    sessionState.get(sessionId, CLICK_MODE_KEY),
    surfaceOf(pointer),
  );
  // The bar drawn holds the level group of any level it is drawn at.
  const levelHeld = viewHeld(
    viewLevelOf(sessionState.get(sessionId, LEVEL_KEY), state.config),
  );
  const projected = {
    ...inForceInputs(current),
    diagnostics: diagnosticsProjection(diagnostics),
    // [LAW:one-source-of-truth] About names the runtime drawing this bar.
    // A configured renderer can still be waiting for its subscriber.
    drawing: { ...drawing, renderer: drawnBy, version: PACKAGE_VERSION },
    feeds,
    ...pointerFacts(pointer, mode, sessionState.get(sessionId, HOVER_KEY)),
    ...instantFacts(document.builtins, at, view.registry.calendar),
  };
  const metrics = isPending(payload.metrics) ? undefined : payload.metrics;
  const sources = sourceSummaryOf(
    [...view.state.sources.keys()],
    view.registry.runSources(),
    document,
  );
  noteFacts(facts, sourceFieldsOf(sources));
  noteFacts(facts, {
    prompts: String(metrics?.messageCount ?? "-"),
    nonPrompts: String(metrics?.nonPrompts ?? "-"),
    pr: prFactOf(payload.git),
    feeds: feedsFact(projected.feeds),
  });
  // [LAW:one-source-of-truth] The options drawDsl draws with are the SAME
  // `effective` struct the payload was just built from, projected by the one
  // `renderOptionsOf` every renderer shares — no second `?? DEFAULT_X`
  // computation to drift from it.
  const renderOpts = renderOptionsOf(effective, width);
  const layout = presentations.layout(sessionId, drawing.by, target);
  const viewParts = partsOf(view.program.compiled, view.store);
  // A retained scene can be sampled with only a wall instant. A running
  // deal also needs this draw's monotonic tick after a wall correction.
  const retain = shown?.usesDealClock ? false : retainScene;
  const prior = retain ? layout?.feedScene : undefined;
  // [LAW:single-enforcer] Diagnostics take precedence over authored `view`
  // panels, and an open `view` panel stays open only while the active config's
  // state gate still admits it — removing a `view` action on reload closes it.
  const viewing = viewedIndex(
    sessionState.get(sessionId, DIAGNOSTICS_VIEWING),
    diagnostics,
  );
  const rawPanel = viewedPanel(sessionState.get(sessionId, PANEL_VIEWING));
  const openPanel =
    viewing === null &&
    rawPanel &&
    state.config.gates.state.validate(PANEL_VIEWING, rawPanel.key).ok
      ? rawPanel
      : null;
  const requestedPanel = openPanel
    ? { segment: openPanel.segment, trigger: openPanel.trigger }
    : undefined;
  const sampled =
    prior &&
    prior.inputs === retainScene &&
    prior.viewInputs === view.inputs() &&
    prior.renderer === drawnBy &&
    prior.drawn.memory.record.source.width === width &&
    prior.drawn.memory.record.source.revision ===
      view.registry.stateRevision() &&
    prior.drawn.viewingPanel === openPanel?.key &&
    wornBy(prior.drawn.memory.motion) === held.lastFrame() &&
    prior.fitsProjection(projected)
      ? sampleFeedScene(prior, at, idle, effective.menuTimeout)
      : undefined;
  // [LAW:dataflow-not-control-flow] The walk draws the motion it is handed.
  const effects = runs ? held : withoutEffects(held);
  // [LAW:single-enforcer] The view's inputs read its source (`bindView`, at
  // its opening): the draw hands only its own instant's facts.
  // [LAW:no-silent-failure] What the walk had to settle for itself and could
  // not honour (`RenderWarning`) is this frame's own, recorded for its
  // renderer by the turn that keeps the frame, so the bar still renders and
  // the indicator counts them.
  const draw = () =>
    drawDsl(
      state.config,
      view.program.compiled,
      view.store,
      view.registry,
      projected,
      at,
      renderOpts,
      // [LAW:one-source-of-truth] The draw's own settings, the session's
      // effect memory and the record of the surface's last frame of the view.
      // The theme, style and effect are not among them: the view's slots settle
      // those names (src/dsl/parts.ts), the same ones its payload's `.effective`
      // fields read.
      {
        ...worn,
        display: parts.display,
        frameClock: clock,
        settingsHold: shown ?? undefined,
        settingsAnimation: parts.settingsAnimation,
        layerIds: parts.settingsTransactions
          ? layerIdentities(entry.revision.snapshot.chain)
          : undefined,
        retainScene: retain !== false,
        effects,
        record: layout?.record,
        idleSince: idleSince ?? undefined,
        viewingPanel: requestedPanel,
      },
    );
  // [LAW:one-source-of-truth] Template term.cols and the physical strip use
  // the same width, including a client whose request spans a resize.
  const projectedDraw = shown
    ? () => viewParts.withShown(shown.shown, effective, draw)
    : draw;
  const result =
    sampled ??
    (width === payload.term.cols
      ? projectedDraw()
      : viewParts.withTerminalWidth(width, projectedDraw));
  const feedScene =
    typeof retain === "symbol"
      ? {
          inputs: retain,
          viewInputs: view.inputs(),
          at,
          renderer: drawnBy,
          idle: sampled ? prior!.idle : idle,
          drawn: result,
          fitsProjection: sampled
            ? prior!.fitsProjection
            : viewParts.fittedProjections(),
        }
      : undefined;
  const {
    frame: drawnFrame,
    sample,
    memory,
    warnings: drawnWarnings,
    segments,
    evaluated,
    cellBreaks,
    rules,
  } = result;
  // [LAW:one-source-of-truth] What each copy click this frame mints copies,
  // read back when the click runs (the copy-diagnostic / copy-panel verbs):
  // the list this renderer last delivered, never text carried in the link.
  // Recorded when the frame reaches its client, so a draw that throws, or an
  // answer that never arrives, leaves the shown frame's copies.
  const copies = new Map(diagnosticCopies(diagnostics));
  // [LAW:single-enforcer] The one place the click mode picks the links a frame
  // shows: a cell is drawn once, so no cell reads the mode
  // (src/render/click-mode-frame.ts).
  const frame = inClickMode(drawnFrame, mode);
  // [LAW:one-source-of-truth] The idle period this walk drew with.
  noteFacts(facts, {
    menuIdle:
      idleSince === null
        ? "-"
        : `${(at - idleSince).toFixed(1)}s/${effective.menuTimeout}s`,
  });
  // [LAW:no-silent-failure] Every frame records what it warned; a record that
  // moved is shown by the renderer's next frame: a feed's next spaced frame,
  // a request's next poll. Nothing wakes for it, since a frame whose own
  // indicator moves what it warns would wake itself forever.
  const geometry: DiagnosticGeometry = {
    width,
    rows,
    // [LAW:one-source-of-truth] What stands in the frame's place is drawn at
    // the depth the frame is encoded at.
    colorCompatibility: frame.depth,
  };
  // [LAW:dataflow-not-control-flow] The viewer, while open, takes the body's
  // place: diagnostics first, else any open `view` segment panel whose content
  // is currently visible.
  const diagnostic =
    viewing &&
    diagnosticPanel(
      diagnostics,
      viewing,
      sessionId,
      drawing.by,
      geometry,
      readings,
    );
  // [LAW:one-source-of-truth] Keep the combined header + textPanel height
  // within the same `viewerRowCap` budget as a stand-in viewer. If the terminal
  // has no room past the header, yield the budget to the panel so ✕ stays shown.
  const panelHeaderRows =
    !diagnostic &&
    openPanel &&
    result.panel &&
    result.panel.headerRows.length < rows
      ? result.panel.headerRows
      : [];
  const textView =
    !diagnostic && openPanel && result.panel
      ? segmentPanel({
          segment: result.panel.segment,
          trigger: openPanel.trigger,
          content: result.panel.content,
          style: result.panel.style,
          scroll: openPanel.scroll,
          sessionId,
          by: drawing.by,
          geometry: {
            ...geometry,
            rows: rows - panelHeaderRows.length,
          },
          time: readings,
        })
      : null;
  if (textView && result.panel) {
    copies.set(panelCopyKey(result.panel.segment), result.panel.copyText);
  }
  const panel = diagnostic || textView;
  const live = diagnostic
    ? standIn(frame, diagnostic.rows, diagnostic.nextChange)
    : textView && result.panel
      ? standIn(
          frame,
          rowsInClickMode([...panelHeaderRows, ...textView.rows], mode),
          frameDeadline(
            textView.nextChange,
            result.panel.nextChange,
            panelHeaderRows.length > 0
              ? result.panel.headerNextChange
              : Infinity,
          ),
          result.panel.pending,
        )
      : frame;
  const renderer = visibleAnimationRenderer(drawnBy, drawing, feeds);
  const preview =
    renderer && !panel
      ? parts.worldStates.previews.draw(
          sessionId,
          live,
          renderer,
          debug.animation,
          readings,
        )
      : undefined;
  const { frame: body, change: startup } = preview
    ? { frame: preview.frame, change: undefined }
    : parts.worldStates.sampleStartup(
        sessionId,
        live,
        startupViewOf(renderer, current, Boolean(panel)),
        readings,
      );
  const fx = wornBy(memory.motion);
  // Each named selection lists its loop times in the same order as its
  // plus-joined names. A still selection has no loop clock.
  const loopTimes = (times: readonly number[]): string =>
    times.map((t) => t.toFixed(3)).join("+") || "-";
  const own =
    fx.own
      .map((o) => `${o.placement}:${o.effect}@${loopTimes(o.loopTimes)}`)
      .join(",") || "-";
  // Each placement fading in, and each dissolving out, on its own clock;
  // `-` for none.
  const passages = (frames: readonly PassageFrame[]): string =>
    frames.map((f) => `${f.placement}@${f.t.toFixed(3)}`).join(",") || "-";
  // [LAW:nothing-unseen] Each warning this frame met, those standing before
  // it and its own walk's, in order; `-` for none. A rule's tag names
  // the slot that fell to its floor (`rule:style`), and a refresh's the
  // variable that stopped (`refresh:stamp`), so the event says which.
  const warnings = drawnWarnings.map(describeWarning);
  const warned =
    [
      ...standing.map(({ warning }) =>
        warning.kind === "file-events"
          ? `${warning.kind}:${warning.state}`
          : warning.kind,
      ),
      ...warnings.map(({ tag }) => tag),
    ].join(",") || "-";
  // [LAW:nothing-unseen] Every fault this frame met, each whole, at the level
  // the bar's list shows it: the errors, the warnings standing before the
  // draw and the walk's own warnings. A request's event spells them against
  // what its session's last event stated (src/daemon/stated-troubles.ts), so
  // a reader learns what the frame could not honour without its viewer, and
  // an unchanged bar costs no message per tick.
  const faults: ReadonlyArray<Fault<FaultKind>> = [
    ...errors.map(({ about, text }) => faultAbout("error", about, text)),
    ...unclassified.map(({ about, text }) =>
      faultAbout("unclassified", about, text),
    ),
    ...standing.map(({ about, warning }) =>
      faultAbout("warning", about, warning.message),
    ),
    ...warnings.map(({ warning, subject }) =>
      faultOf("warning", warning.kind, warning.message, subject),
    ),
  ];
  const diagnosticsRecord = frameWarnings(warnings, faults);
  const warningsNew = warningsMoved(
    diagnosticsRecord,
    presentations.diagnostics(sessionId, drawing.by),
  );
  noteFacts(facts, {
    effect: fx.effect,
    effectT: loopTimes(fx.loopTimes),
    // The rate the session's animation clock ran at for this frame.
    speed: `${fx.speed}x`,
    effectRows: `${fx.made}made/${fx.reused}reused`,
    effectOwn: own,
    fadeBasis: fx.basis,
    stateRev: String(fx.revision),
    fades: passages(fx.fades),
    leaves: passages(fx.leaves),
    // What the body drew: whether anything on it changes without new data.
    motion: body.motion,
    // How many of the view's parts it evaluated: between data changes, only
    // those that read the instant (src/dsl/parts.ts).
    evaluated: String(evaluated),
    // How many strip items dividing cells too wide for a line added.
    cellBreaks: String(cellBreaks),
    // The sources it drew as not answered yet; `-` for none.
    pending: body.pending.join(",") || "-",
    // Each globals rule in force, as its slot settled it: `kept` outside the
    // draw, `per-draw` at this frame's instant; `-` for none.
    rules: [...rules].map(([slot, how]) => `${slot}:${how}`).join(",") || "-",
    err: errors.length > 0 ? "Y" : "N",
    clickError: clickHold.kind === "none" ? "-" : clickHold.kind,
    // Each pipe event as this frame showed it, in the order held: `-` for
    // none at all.
    pipeEvent:
      daemonWarnings
        .filter(({ warning }) => warning.kind === "launch-pipes")
        .map(({ warning }) => warning.hold)
        .join(",") || "-",
    // How many repositories the bar asked about.
    ask: String(questions.length),
    warn: warned,
    // What the indicator counted, and whether this frame's warnings moved
    // its renderer's record (`new`) or matched it (`kept`).
    diag: String(diagnostics.length),
    warnRecord: warningsNew ? "new" : "kept",
    // The message or text panel the viewer showed in the body's place, `-` while closed.
    viewer:
      viewing !== null
        ? `${viewing.index}/${diagnostics.length}@${panel!.top.line + 1}+${panel!.top.offset}`
        : textView !== null && result.panel
          ? `${result.panel.segment}@${textView.top.line + 1}+${textView.top.offset}`
          : "-",
  });
  // Some values age outside the template clock. Reproject them at the same
  // boundaries as a full draw, even when no host input arrives.
  // [LAW:one-source-of-truth] Autonomous feeds and panels can change
  // warnings or the trailing frame rate without a host input. A receipt
  // that changes the next draw also needs a fresh poll.
  // The first accepted menu starts its idle clock. Only a subsequent
  // draw knows the closing flash's first deadline.
  const hasMenu = frame.rows.some((row) => row.kind === "menu");
  const reusable =
    drawing.by === "request" &&
    (!hasMenu || idleSince !== null || debug.open) &&
    !warningsNew &&
    !startup &&
    !lagMs &&
    clickHold.kind !== "owed" &&
    !daemonEvents.some(({ hold }) => hold === "owed") &&
    following.size === 0 &&
    Object.values(feeds).every(({ subscribers }) => subscribers === 0);
  const projectedUntil =
    (reusable || (retain === true && sample)) && !panel && !preview
      ? Math.min(
          clickHold.kind === "held"
            ? eventExpiresAt(clickHold.error, CLICK_ERROR_HOLD_S)
            : Infinity,
          ...daemonEvents.map(({ shown, hold }) =>
            hold === "held"
              ? eventExpiresAt(shown.event, DAEMON_EVENT_HOLD_S)
              : Infinity,
          ),
          document.builtins.today.kind === "ok"
            ? view.registry.calendar.nextMidnight(at * 1000) / 1000
            : Infinity,
        )
      : at;
  return {
    pollUntil: reusable && projectedUntil > at ? projectedUntil : undefined,
    sample:
      sample && projectedUntil > at
        ? (instant) => {
            if (instant < at || instant >= projectedUntil) return undefined;
            const next = sample(instant);
            return (
              next && {
                nextChange: frameDeadline(next.nextChange, projectedUntil),
                rows: rowsInClickMode(next.rows, mode),
              }
            );
          }
        : undefined,
    drawn: {
      body: { ...body, [transitions]: current.transitions },
      windowRows:
        declared.lane === "window" && document.displays.windowRows
          ? { requested: document.displays.windowRows, available: bound }
          : undefined,
      preview: preview?.window,
      viewerOpen: viewing !== null,
      diagnostics,
      geometry,
    },
    evaluated,
    cellBreaks,
    clickShown,
    eventsShown: eventsShown.length > 0 ? eventsShown : undefined,
    declared,
    trouble: {
      faults: diagnosticsRecord.faults,
      failedSources: sources.failed,
    },
    candidate: {
      session: sessionId,
      by: drawing.by,
      cadence: drawingCadence(drawnBy, drawing),
      // [LAW:no-ambient-temporal-coupling] Only active session reels need
      // the accepted speed checkpoint. Deal receipts stay on the host tick clock.
      transition: shown?.usesSessionClock && record ? record : undefined,
      startup,
      acceptPreview: preview?.accept,
      target,
      frame: {
        config,
        layout: {
          record: memory.record,
          segments,
          feedScene,
        },
        motion: memory.motion,
        diagnostics: diagnosticsRecord,
        copies,
        menu: {
          tick: readings.tick,
          // [LAW:no-ambient-temporal-coupling] A click mode the user left on,
          // and a level view held, are open state as a menu is: the same idle
          // period ends them.
          shown: !debug.open && (hasMenu || modeIsOpen(mode) || levelHeld),
          timeoutS: effective.menuTimeout,
        },
      },
    },
  };
}

// [LAW:types-are-the-program] What each error a draw lists is, named once:
// the kind its fault is noted by, and what it is about: the file a dropped
// write names, or the task that threw.
type DrawErrorKind =
  | "refused-args"
  | "hints"
  | "hook"
  | "load"
  | "broken"
  | "dropped"
  | "click"
  | "task-threw";
interface DrawError extends SourcedText {
  readonly about: About<DrawErrorKind>;
}

// [LAW:one-source-of-truth] Every kind a fault is noted by, derived from the
// producers' own unions, so a new kind of warning or error is a fault's kind
// with no list here to extend.
type FaultKind =
  | DrawErrorKind
  | KindAt<"unclassified">
  | StandingWarning["kind"]
  | RenderWarning["kind"];

const faultOf = (
  level: Fault["level"],
  kind: FaultKind,
  message: string,
  subject?: string,
): Fault<FaultKind> => ({ level, kind, subject, message });

// [LAW:one-source-of-truth] An error's fault is noted by the about its viewer
// message carries, so the two cannot name different ones.
const faultAbout = (
  level: Fault["level"],
  about: About<FaultKind>,
  message: string,
): Fault<FaultKind> =>
  faultOf(
    level,
    about.kind,
    message,
    about.rule === "subject" ? about.subject : undefined,
  );

// A session's config layer as a message names it: the renderer is handed
// its text and never a path, so it is named from the state directory.
const sessionConfigName = (session: SessionId): string =>
  `sessions/${session}/${SESSION_FILES.config}`;

// [LAW:one-type-per-behavior] A standing warning that is its message alone:
// the warning a load carried, beside what a draw could not honour
// (`load`); what the config's watch cannot hear, so an edit may not reload
// (`config-watch`); the facts the bar is drawn from being behind, the latest
// turn not stamped (`facts`); what keeps the session's tmux window from being
// followed (`window`); why the host cannot observe the tmux server the
// session's lane needs (`tmux`); a field the daemon started this renderer with
// that its build lacks (`unknown-boot`); and a kind of source the daemon has
// no read for (`unknown-read`).
interface MessageWarning {
  readonly kind:
    | "feed-lag"
    | "load"
    | "config-watch"
    | "facts"
    | "window"
    | "tmux"
    | "session-config"
    | "unknown-boot"
    | "unknown-read";
  readonly message: string;
}

// A daemon event a draw shows, and why: inside the hold, or owed past it.
interface ShownDaemonEvent<Event extends DaemonEvent = DaemonEvent> {
  readonly shown: Event;
  readonly hold: Exclude<EventHold, "over">;
}

// [LAW:single-enforcer] The level each of the daemon's events is shown at: a
// task that threw is a fault in the daemon, a line a renderer wrote at a
// severity the daemon cannot tell is that, and each other event is a warning.
// [LAW:dataflow-not-control-flow] A kind picks a row; nothing branches on it.
const DAEMON_EVENT_LEVELS = {
  "task-threw": "error",
  unclassified: "unclassified",
  "renderer-ended": "warning",
  "act-failed": "warning",
  "launch-pipes": "warning",
  "store-load": "warning",
  saturated: "warning",
} as const satisfies Record<DaemonEventKind, Fault["level"]>;
type KindAt<Level extends Fault["level"]> = {
  [Kind in DaemonEventKind]: (typeof DAEMON_EVENT_LEVELS)[Kind] extends Level
    ? Kind
    : never;
}[DaemonEventKind];
const atLevel =
  <Level extends Fault["level"]>(level: Level) =>
  (
    event: ShownDaemonEvent,
  ): event is ShownDaemonEvent<DaemonEvent<KindAt<Level>>> =>
    DAEMON_EVENT_LEVELS[event.shown.kind] === level;

// [LAW:single-enforcer] Which of the daemon's events a render shows: by the
// one hold every event of the daemon's own is held by.
function daemonEventsAt(
  held: readonly DaemonEvent[],
  at: Instant,
  render: Drawing["by"],
): ShownDaemonEvent[] {
  return held.flatMap((shown) => {
    const hold = eventHoldAt(shown.event, DAEMON_EVENT_HOLD_S, at, render);
    return hold === "over" ? [] : [{ shown, hold }];
  });
}

// [LAW:no-silent-failure] The daemon's own events that warn: a launched
// program's pipe that outlived its launch, one warning per what it met; a
// renderer process that ended, taking its unsaved edits and Back history
// with it, so the bar the next one draws
// says so; and an act that failed where no session's bar could hold it.
interface DaemonEventWarning {
  readonly kind: KindAt<"warning">;
  readonly message: string;
  readonly hold: ShownDaemonEvent["hold"];
}

// What stands before a draw, whatever the draw then meets.
type StandingWarning =
  | FileEventsWarning
  | LifelineWarning
  | StoreUnsavedWarning
  | FeederRefusedWarning
  | DaemonEventWarning
  | MessageWarning;

// A standing warning and what it is about: a kind that recurs (a pipe event's
// count, a load's file) is about its subject, so its words change while it
// stays one message.
interface Standing<Warning extends StandingWarning = StandingWarning> {
  readonly warning: Warning;
  readonly about: About<StandingWarning["kind"]>;
}

const alone = (warning: StandingWarning): Standing => ({
  warning,
  about: aboutKind(warning.kind),
});

// What one render drew: the body — the bar, or the viewer in its place — and
// what the statusline's handoff line is drawn from: whether the body is the
// viewer, the draw's one diagnostic list, and the geometry.
interface DrawnBar {
  readonly body: Frame;
  readonly windowRows?: { requested: number; available: number };
  readonly preview?: WindowPreview;
  readonly viewerOpen: boolean;
  readonly diagnostics: DiagnosticList;
  readonly geometry: DiagnosticGeometry;
}

// A render request's answer: the bar drawn for its client.
export interface RequestAnswer {
  // What this request's client is shown: the statusline's frame to Claude
  // Code's statusline, the bar to a client drawing it itself.
  readonly frame: Frame;
  readonly displayedEvents?: readonly DaemonEvent[];
  // What the frame met that went wrong, which the request's event states.
  readonly trouble: Trouble;
  // What to record once that frame reached its client (`deliver`).
  readonly delivery: Delivery;
}

export function answerRequest(
  parts: RendererParts,
  req: TakenRequest,
  presentation: TerminalSize & Pick<ClientHints, "client">,
  facts: RequestFacts,
): RequestAnswer {
  const { time, feeds } = parts;
  const sessionId = req.sighting.sessionId;
  using setup = setUpRender(
    parts,
    req,
    { at: time.at, tick: time.tick },
    facts,
    presentation,
  );
  const client = roleOf(presentation.client ?? null);
  const toStatusline = !DRAWS_BAR_ITSELF[client];
  const following = new Set(feeds.following(sessionId));
  if (setup.view.source.facts().displays.windowShown) following.add("window");
  const {
    drawn,
    clickShown,
    eventsShown,
    declared,
    candidate,
    trouble,
    pollUntil,
  } = drawRender(
    parts,
    setup,
    { by: "request", client },
    following,
    feeds.feedsOf(sessionId, time.tick),
    null,
  );
  const elsewhere = handedOffTo(declared, following);
  const frame = toStatusline
    ? statuslineOf(setup, drawn, elsewhere, parts.settingsTransactions)
    : drawn.body;
  // [LAW:nothing-unseen] Which lane the statusline handed the bar to. How
  // long the turn took is the host's `drew=`, timed around the turn.
  noteFacts(facts, {
    handoff: (toStatusline ? elsewhere : null) ?? "-",
  });
  return {
    frame,
    displayedEvents: eventsShown,
    trouble,
    delivery: {
      order: parts.renderCache.presentations.nextOrder(),
      candidate,
      clickShown,
      pollUntil,
    },
  };
}

// What a frame that reached its client showed, which its delivery records:
// what its copy clicks copy and the session's click error.
export interface Delivery {
  readonly pollUntil?: number;
  readonly order: number;
  readonly candidate: FrameCandidate;
  readonly clickShown: ClickErrorRecord | null;
}

export type PrepareDelivery = (delivery: Delivery) => EffectId;

// [LAW:single-enforcer] The accepted receipt commits the layout, startup
// observation and any answered click error.
export function deliver(
  parts: RendererParts,
  delivery: Delivery,
): Acceptance | null {
  const { candidate, clickShown } = delivery;
  const accepted = parts.renderCache.acceptFrame(delivery.order, candidate);
  if (accepted === null) return null;
  candidate.acceptPreview?.();
  if (candidate.startup)
    parts.worldStates.acceptStartup(candidate.session, candidate.startup);
  if (clickShown !== null)
    answeredClickError(parts.sessionState, candidate.session, clickShown);
  return accepted;
}

// What Claude Code's statusline shows of `drawn`: the bar, or — while a lane
// draws it `elsewhere` — the handoff line, which says where, with the bar's
// indicator after it. [LAW:one-source-of-truth] The indicator reads the draw's
// one list, and its click opens the one viewer: while it is open the statusline
// shows it, the same body the lanes draw.
function statuslineOf(
  { sessionId, view, entry }: RenderSetup,
  drawn: DrawnBar,
  elsewhere: Lane | null,
  guarded?: boolean,
): Frame {
  if (elsewhere === null || drawn.viewerOpen) {
    const room = drawn.windowRows;
    return room
      ? reserveStatusline(drawn.body, room.requested, room.available)
      : drawn.body;
  }

  // [LAW:one-source-of-truth] What a reset leaves is the whole bar's, as
  // the lane it hands off to is: a view leaves out files a reset keeps.
  const effective = view.source.wholeEffective();
  const defaultAfterReset = entry.whole.state.rendererAfterReset.get(
    effective.preset,
  );
  // [LAW:no-silent-failure] The reset defaults hold one entry for each preset
  // the config resolves, so a missing one is a broken load, said as one
  // rather than drawn as some renderer.
  if (defaultAfterReset === undefined)
    throw new Error(
      `No renderer reset default for resolved preset '${effective.preset}'`,
    );
  return standIn(
    drawn.body,
    handoffRows(
      laneHandoff(
        sessionId,
        writableRoles(view.configAccess()),
        elsewhere,
        defaultAfterReset,
        guarded ? layerIdentities(entry.revision.snapshot.chain) : undefined,
      ),
      drawn.diagnostics,
      sessionId,
      drawn.geometry,
    ),
  );
}
