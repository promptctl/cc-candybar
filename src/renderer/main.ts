// The main renderer, in process: today's request answer behind the renderer
// interface (src/renderer-interface/interface.ts). A `context` turn records
// the session's context and opens its view there, so its output names what
// the view reads before the request after it waits. A `config` turn hands in
// what discovery found at an origin the renderer names, and resumes waiting
// work that still needs it. A request draws the bar at the session's current
// context and returns it as a `present` in the request's own slot. That present's
// `effect-done` records what the frame showed, once the host says whether its
// client took it. A world state the host hands in, with a `context` or alone,
// is what the session's views draw from, and a retire ends what the renderer
// holds of the session. A click acts in its turn, and a `due` runs what the
// renderer held for its tick: work deferred, the close of a session's idle
// menus, and its feeds' frames. Every output says what the open views need
// read, which origins' config the renderer holds, and when it next wants a
// turn, as they stand once the turn's act has landed.

import type { CapacityOwner } from "../renderer-interface/session-capacity.js";
import {
  answerRequest,
  deliver,
  openSession,
  contextFacts,
  renderFrames,
  retireSession,
  viewLanes,
  type Delivery,
  type PrepareDelivery,
  type RendererParts,
} from "./draw-bar.js";
import { TurnTime } from "./turn-time.js";
import { TurnLog } from "./turn-log.js";
import { runEach } from "../utils/run-each.js";
import { FEED_PERIODS, Feeds } from "./feeds.js";
import type { DeclaredLanes } from "../config/lanes.js";
import {
  noteFacts,
  type RequestFacts,
} from "../daemon/foundations/request-event.js";
import { clickTurn } from "./click.js";
import {
  verbsOver,
  type DaemonVerbContext,
  type MainRendererParts,
} from "./verbs/port.js";
import type { StoreWrite } from "../renderer-interface/stored-state.js";
import type { PresentationInput } from "../renderer-interface/presentation.js";
import {
  historyAfter,
  type SessionHistory,
} from "../renderer-interface/history-storage.js";
import { createGates } from "../daemon/foundations/gates.js";
import { roleOf } from "../daemon/foundations/sighting-roles.js";
import { originKey, type RenderOrigin } from "../config-hint.js";
import { type CheckedRenderRequest } from "../renderer-interface/request-context.js";
import type {
  DebugSnapshot,
  DebugWhat,
} from "../daemon/foundations/debug-types.js";
import { holdClickError } from "../daemon/foundations/click-error.js";
import { floorOf } from "../config/globals-fields.js";
import { EditTransactions } from "./edit-transaction.js";
import { SessionState } from "./session-state.js";
import { SettingsHistory } from "./settings-history.js";
import { stageNavigation } from "../renderer-interface/navigation.js";
import { NavigationHistory } from "./navigation-history.js";
import { ActsOnTheirWay } from "./acts.js";
import { WorldStates } from "./world-states.js";
import { sessionSource, type SessionSource } from "./session-source.js";
import {
  configLoadedLine,
  RenderCache,
  type StateDeps,
  renderCacheBudget,
} from "./render-cache.js";
import {
  buildDebugSnapshot,
  EMPTY_RENDER_MAP,
  serializeSegmentCells,
} from "./debug.js";
import { earliestOf, type Tick } from "../utils/instant.js";
import { rendererFailureOf } from "../daemon/foundations/verb-error.js";
import {
  isCommand,
  type Command,
  type ConfigOffer,
  type Effect,
  type TurnFailure,
  type TurnFinalizer,
  type EffectId,
  type Event,
  type Notification,
  type PushedFrame,
  type ReplyTo,
  type Renderer,
  RENDERER_WIRE_VERSION,
  type RendererBoot,
  type RendererConstruction,
  type SessionRenderer,
  type Subscriptions,
} from "../renderer-interface/interface.js";
import type { FeedResume } from "../renderer-interface/feed-history.js";
import { ConfigWrites } from "./config-writes.js";
import { Kept } from "../var-system/store.js";
import { compareStructural, computed, reaction, runInAction } from "mobx";
import type { SessionId } from "../daemon/foundations/session-id.js";

// How a turn ended, apart from what it returned.
type Ended<T> = { readonly kind: "answered"; readonly value: T } | TurnFailure;

type CommandKind = Command["kind"];
type CommandByKind = {
  [K in CommandKind]: Extract<Command, { readonly kind: K }>;
};
type ReplyByKind = { [K in CommandKind]: ReplyTo<K> };

// [LAW:one-type-per-behavior] Each store the profile holds, as a turn reaches
// it: a request moves its session to the newest end, and the turn's writes
// are what moved since the last drain.
interface HeldStore {
  heard?(session: SessionId): void;
  drain(): readonly StoreWrite[];
}
type Stores = Readonly<Record<StoreWrite["store"], HeldStore>>;

export function mainRenderer(
  parts: MainRendererParts,
  stores: Stores,
  wireVersion: number = RENDERER_WIRE_VERSION,
): Renderer {
  const { time, turnLog, feeds, menuIdle } = parts;
  // [LAW:single-enforcer] What each present's frame records once it reached
  // its client, held from the turn that returned it until its one
  // `effect-done`: the host settles every present it is handed, so this
  // holds only presents still on their way.
  const deliveries = new Map<EffectId, Delivery>();
  const prepareFor =
    (input?: PresentationInput): PrepareDelivery =>
    (delivery) => {
      const id = parts.mint();
      if (input === undefined) {
        deliveries.set(id, delivery);
        return { id };
      }
      const { portable, proposal } = parts.renderCache.presentations.propose(
        delivery.candidate,
        input,
      );
      deliveries.set(id, { ...delivery, portable });
      return { id, proposal };
    };
  // The subscriptions this renderer last returned: none before its first turn.
  let subscriptions: Subscriptions = {
    sources: {},
    managedFolders: [],
    configSelections: [],
    lanes: {},
    configs: [],
  };
  let wake: Tick | null = null;
  // Read the current origin and live request when the session opens its view.
  const opening = new Set<SessionId>();
  // [LAW:no-ambient-temporal-coupling] A session waits in `opening` until
  // its view opens, by this or by a request's answer: an opening that throws
  // keeps it there, so its origin's next `config` turn opens it again.
  const openWaiting = (session: SessionId) => () => {
    openSession(parts, session);
    opening.delete(session);
  };

  // [LAW:no-ambient-temporal-coupling] Every cold entry first tries the
  // admitted selection. Even a build that rejects it must try the latest
  // offer and report its own selection and diagnostics.
  const configure = (
    origin: RenderOrigin,
    { config, retained }: ConfigOffer,
  ): void => {
    if (typeof retained !== "object") {
      parts.renderCache.configure(
        origin,
        config,
        retained === "current" ? "offered" : "previous",
      );
      return;
    }
    runEach([
      () => {
        parts.renderCache.configure(origin, retained, "offered");
        parts.renderCache.getOrCreate(origin);
      },
      () => parts.renderCache.configure(origin, config),
    ]);
  };

  const reconfigure = (origin: RenderOrigin, offer: ConfigOffer): void => {
    runEach([
      () => configure(origin, offer),
      () =>
        runEach(
          parts.edits
            .configured(origin, offer.config)
            .map((sid) => () => parts.renderCache.refreshEditedView(sid)),
        ),
    ]);
  };

  // [LAW:types-are-the-program] Every command has a handler with its own
  // input and required reply. Notification handlers cannot answer a command.
  const commands: {
    readonly [K in CommandKind]: (event: CommandByKind[K]) => ReplyByKind[K];
  } = {
    stats: () => ({
      kind: "stats",
      stats: {
        renderCache: parts.renderCache.stats,
        effectCache: parts.renderCache.presentations.stats().effects,
        sessionState: parts.sessionStats(),
        menuIdle: menuIdle.stats(),
        rendererTurns: {
          parked: opening.size,
          presents: deliveries.size,
          deferrals: time.deferrals(),
        },
        framesDrawn: feeds.drawn(),
      },
    }),
    debug: ({ what }) => ({
      kind: "debug",
      snapshot: debugOf(parts.renderCache, what),
    }),
    // [LAW:no-ambient-temporal-coupling] No journal opens after this: a turn
    // runs whole, so none is in flight.
    "close-journal": () => {
      parts.configWrites.close();
      return { kind: "close-journal" };
    },
    "close-views": () => {
      // The feeds release their pins before the corresponding views close.
      feeds.closeAll(time.tick);
      parts.renderCache.close();
      return { kind: "close-views" };
    },
  };
  const command = <K extends CommandKind>(
    event: CommandByKind[K] & { readonly kind: K },
  ): ReplyByKind[K] => commands[event.kind](event);

  // [LAW:single-enforcer] A turn's effects go to the sink its input holds,
  // so a turn that throws still hands on what it did before the throw: a
  // click's changes are owed their `effect-done` however its handler ended.
  // [LAW:no-ambient-temporal-coupling] A turn runs whole: it awaits nothing,
  // so the host's mailbox, which sends the next input only once this one has
  // answered, is the one order of the renderer's turns.
  const notify = (
    event: Notification,
    record: RequestFacts,
    effects: Effect[],
    frames: PushedFrame[],
    prepare: PrepareDelivery,
    feedResumes?: readonly FeedResume[],
  ): void => {
    switch (event.kind) {
      case "start": {
        const configs = new Map(
          event.configs.map((offer) => [originKey(offer.origin), offer]),
        );
        // [LAW:no-ambient-temporal-coupling] A replacement opens its views
        // against the offered facts in the first turn. An older selected
        // input establishes the state the ordinary latest attempt reloads.
        const offered = (at: RenderOrigin): void => {
          const key = originKey(at);
          const offer = configs.get(key);
          if (offer === undefined) return;
          configs.delete(key);
          configure(offer.origin, offer);
        };
        // The feeds first: a watched session's feed pins its view before
        // the view opens. Each session opens as its `context` would, so one
        // at an origin the renderer holds no config for waits for it, and
        // each whatever another's opening, its offer, or a feed, threw.
        const open = () =>
          runEach([
            () => feeds.view(event.viewers, time.tick, feedResumes),
            // A session's offer and its opening are steps of their own: an
            // offer that throws still records the latest config, and the
            // session's context still opens over it.
            ...event.sessions.flatMap(({ context, worldState }) => [
              () => offered(context.requested),
              () =>
                notify(
                  { kind: "context", context, worldState },
                  record,
                  effects,
                  frames,
                  prepare,
                ),
            ]),
            // A live session gets its cache entry before idle entries warm,
            // so they cannot take the budget a pinned view needs.
            () =>
              runEach(
                [...configs.values()].map(({ origin, retained }) => () => {
                  offered(origin);
                  if (retained !== undefined)
                    parts.renderCache.getOrCreate(origin);
                }),
              ),
          ]);
        feeds.rebuildViews(feedResumes, open);
        return;
      }
      case "context": {
        const { context, worldState } = event;
        const session = context.hookData.session_id;
        const previous = parts.worldStates.contextOf(session);
        const origin = context.requested;
        if (event.handoff !== undefined) reconfigure(origin, event.handoff);
        contextFacts(context, record);
        noteFacts(record, { encoding: context.encoding });
        // Historical wires proposed recency from the renderer. Live stores
        // defer to the host that received the request.
        for (const store of Object.values(stores)) store.heard?.(session);
        // [LAW:one-source-of-truth] A view cannot observe a new context
        // while it is still bound to the previous origin's config.
        runInAction(() => {
          parts.worldStates.open(context, worldState);
          const editMoved = parts.edits.moved(session, origin);
          if (
            editMoved ||
            (previous !== null &&
              originKey(previous.durable.origin) !== originKey(origin))
          )
            parts.renderCache.retireSession(session);
          opening.add(session);
          if (!parts.renderCache.holdsConfig(origin)) {
            record.push(["parked", "context"]);
            return;
          }
          openWaiting(session)();
        });
        return;
      }
      case "config": {
        const key = originKey(event.origin);
        const sessions = [...opening].filter(
          (session) =>
            originKey(parts.worldStates.requestOf(session).requested) === key,
        );
        runEach([
          () => reconfigure(event.origin, event),
          ...sessions.map(openWaiting),
        ]);
        return;
      }
      case "request": {
        // [LAW:one-source-of-truth] The request supplies its own presentation
        // and reply slot. The current session record supplies what is drawn.
        const current = parts.worldStates.requestOf(
          event.context.hookData.session_id,
        );
        // [LAW:no-silent-failure] The host settles this request's answer in
        // this turn, so it sends one only once the origin's config is held.
        // Checked here, before a present is minted, because a session drawing
        // its edit draft loads without asking for the delivery.
        if (!parts.renderCache.holdsConfig(current.requested))
          throw new Error(
            `config is pending for session ${JSON.stringify(current.hookData.session_id)}`,
          );
        const { frame, delivery, displayed, displayedEvents, awaiting } =
          answerRequest(parts, current, event.context.hints, record);
        // Its answer opened the session's view, so it waits for none.
        opening.delete(current.hookData.session_id);
        // [LAW:one-source-of-truth] A `cc-candybar frames` client discards
        // its answer, so only Claude Code's own statusline client shows one,
        // and an answer no display shows proposes no presentation.
        const { id, proposal } = prepare(delivery);
        const shown =
          roleOf(event.context.hints.client ?? null) === "statusline";
        effects.push({
          kind: "present",
          id,
          ...(shown && proposal && { proposal }),
          session: event.context.hookData.session_id,
          surface: "statusline",
          request: event.id,
          frame,
          displayed,
          displayedEvents,
          awaiting,
        });
        return;
      }
      case "world-state":
        if (!parts.worldStates.take(event.worldState))
          record.push(["world-state", "no-live-session"]);
        return;
      case "retire":
        opening.delete(event.session);
        parts.edits.retire(event.session);
        retireSession(parts, event.session);
        return;
      case "effect-done": {
        if (parts.verbs.changeDone(event.of, event.outcome, effects)) {
          // A click's file changes settle in its own host slot, after the
          // renderer receives the committed configuration. Its next draw can
          // now show that configuration and the click's consequence together.
          if (event.session !== null && event.outcome.kind !== "closing")
            feeds.wake(event.session, "interaction", time.tick);
          return;
        }
        if (parts.acts.done(event.of, event.session, event.outcome)) {
          if (
            event.session !== null &&
            (event.outcome.kind === "failed" ||
              event.outcome.kind === "refused")
          )
            feeds.wake(event.session, "interaction", time.tick);
          return;
        }
        const delivery = deliveries.get(event.of);
        // [LAW:no-silent-failure] An effect this renderer never returned, or
        // one already settled, is the host's bug: said, never ignored.
        if (delivery === undefined)
          throw new Error(
            `effect-done for effect ${event.of}, which is no present, change or act on its way`,
          );
        deliveries.delete(event.of);
        // [LAW:single-enforcer] Only a draw the host presented records its
        // surface's presentation; one it did not says why.
        if (event.outcome.kind !== "ok") {
          record.push(
            ["delivery", event.outcome.kind],
            ["reason", event.outcome.reason],
          );
          return;
        }
        const { presentation } = event.outcome;
        // [LAW:no-silent-failure] A delivered draw always carries the
        // host's verdict.
        if (presentation === undefined)
          throw new Error(
            `effect-done for delivery ${event.of} carries no presentation verdict`,
          );
        if (presentation !== "presented")
          record.push(["presentation", presentation]);
        else {
          const accepted = deliver(parts, event.of, delivery);
          // [LAW:no-silent-failure] A presented draw whose surface's view the
          // renderer has since replaced or let go is no record of it.
          if (accepted === null) record.push(["presentation", "unaccepted"]);
          else if (delivery.kind === "frame" && accepted.faults !== null)
            record.push(
              ["surface", delivery.candidate.surface],
              ["faults", accepted.faults],
            );
        }
        return;
      }
      case "click": {
        const { click } = event;
        const live =
          click.scope === "session" && event.displayed === undefined
            ? parts.worldStates.contextOf(click.session)
            : null;
        const context =
          click.scope === "session" ? (live ?? event.context) : null;
        if (context !== null) {
          const { origin } = context.durable;
          // [LAW:no-ambient-temporal-coupling] The writer owns this turn's
          // verdict. A click can never resume in another writer's turn.
          if (event.coldConfig !== undefined) {
            const offered = event.context?.durable.origin;
            if (
              offered !== undefined &&
              originKey(offered) === originKey(origin)
            )
              configure(origin, event.coldConfig);
          }
          if (!parts.renderCache.holdsConfig(origin))
            throw new Error(
              `no configuration for this click's origin ${originKey(origin)}`,
            );
        }
        const prior =
          click.scope === "session"
            ? parts.edits.view.revision(click.session)
            : undefined;
        clickTurn(parts, { ...event, context }, effects, record);
        if (
          click.scope === "session" &&
          prior !== parts.edits.view.revision(click.session)
        )
          feeds.wake(click.session, "interaction", time.tick);
        return;
      }
      case "viewers":
        feeds.view(event.viewers, time.tick, feedResumes);
        return;
      case "due": {
        const busy = new Set(event.pendingClicks);
        // [LAW:dataflow-not-control-flow] Every owner of a tick, in one
        // order: held work first (a walk's load, a settled write), so the
        // menus a close reads and the frames drawn after it see it landed;
        // then the closes, so the frames drawn show them. Each owner runs
        // whatever one before it threw, so one session's failure stalls no
        // other's close or frames.
        runEach([
          () => time.runDue(),
          () => closeIdleMenus(parts, effects, busy),
          () =>
            feeds.drawDue({ at: time.at, tick: time.tick }, frames, prepare),
        ]);
        return;
      }
    }
  };

  const sources = computed(() => parts.renderCache.subscriptions().sources, {
    equals: compareStructural,
  });
  const managedFolders = computed(() => parts.renderCache.managedFolders(), {
    equals: compareStructural,
  });
  const configSelections = computed(
    () => parts.renderCache.configSelections(),
    {
      equals: compareStructural,
    },
  );
  const laneDeclaration = computed(
    () => {
      // [LAW:one-source-of-truth] Named by the same open views: a session whose
      // view closes stops being named, so its switches go. Each switch comes
      // from the view, or from the last returned plan for a draft whose
      // committed config is not held.
      const lanes: Record<SessionId, DeclaredLanes> = {};
      const unprepared = new Map<string, RenderOrigin>();
      for (const session of Object.keys(sources.get()) as SessionId[]) {
        const editing = parts.edits.draft(session) !== null;
        let committed = null;
        if (editing) {
          const { requested } = parts.worldStates.requestOf(session);
          // [LAW:no-ambient-temporal-coupling] A draft's preview is alive
          // while its committed config is not held. Keep its last committed
          // lane switches until the host supplies that config again.
          const delivered = parts.renderCache.holdsConfig(requested);
          const state = parts.renderCache.committedState(requested);
          if (!delivered || state === null) {
            if (delivered) unprepared.set(originKey(requested), requested);
            // [LAW:no-ambient-temporal-coupling] exception: an input MobX
            // cannot see. `subscriptions` is the last plan `declare` returned
            // to the host, and `declare`, its one writer, assigns only what
            // this derivation produced, so the read returns this derivation's
            // own earlier output.
            const held = subscriptions.lanes[session];
            if (held !== undefined) lanes[session] = held;
            continue;
          }
          committed = { settings: parts.edits.committed, state };
        }
        const switches = viewLanes(parts, session, committed);
        if (switches !== null) lanes[session] = switches;
      }
      return { lanes, unprepared: [...unprepared.values()] };
    },
    { equals: compareStructural },
  );
  const configOrigins = computed(
    (): Subscriptions["configs"] => {
      // [LAW:one-source-of-truth] The origins whose config the renderer holds:
      // each live session's, from its context until its retire, each a cache
      // entry loads from until its eviction, the one whose click's consequence
      // waits on its landing, once each.
      const configs = new Map<string, RenderOrigin>();
      const landing = parts.verbs.landing();
      for (const origin of [
        ...parts.worldStates.sessions().flatMap((session) => {
          const context = parts.worldStates.contextOf(session);
          return context === null ? [] : [context.durable.origin];
        }),
        ...(landing === null ? [] : [landing]),
      ])
        configs.set(originKey(origin), origin);
      for (const origin of parts.renderCache.origins())
        configs.set(originKey(origin), origin);
      return [...configs]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, origin]) => origin);
    },
    { equals: compareStructural },
  );

  // [LAW:carrying-cost] Keep this observed until the views close. A draw
  // that only moves its next wake does not rewalk views or origins.
  const declaration = new Kept("renderer subscriptions", () => {
    const { lanes, unprepared } = laneDeclaration.get();
    return {
      plan: {
        sources: sources.get(),
        managedFolders: managedFolders.get(),
        lanes,
        configs: configOrigins.get(),
        configSelections: configSelections.get(),
      },
      unprepared,
    };
  });
  let observed: ReturnType<typeof declaration.read> | undefined;
  // [LAW:no-ambient-temporal-coupling] An offered delivery still needs
  // pruning if collection throws and the next turn retains the same origins.
  let pruneOwed = false;
  const declare = (configOffered: boolean): void => {
    pruneOwed ||= configOffered;
    let next = declaration.read();
    if (next !== observed && next.unprepared.length > 0) {
      // [LAW:effects-at-boundaries] An edit can outlive eviction of its
      // committed entry. Reload that entry only when dependencies change,
      // outside the derivation: the load can itself retire other views.
      for (const origin of next.unprepared)
        parts.renderCache.getOrCreate(origin);
      next = declaration.read();
    }
    if (pruneOwed || subscriptions.configs !== next.plan.configs) {
      parts.renderCache.prune(new Set(next.plan.configs.map(originKey)));
      pruneOwed = false;
    }
    observed = next;
    subscriptions = next.plan;
  };

  // [LAW:one-source-of-truth] The exhaustive drain record supplies both
  // the store order and the name of each drain's diagnostic.
  const storeOrder = Object.keys(stores) as Array<keyof Stores>;

  // [LAW:single-enforcer] Every turn ends here:
  // each successful store drain belongs to this answer even if another
  // finalizer throws. Standing declarations advance only after collection.
  const ending = <T>(event: Event, run: () => T) => {
    let outcome: Ended<T>;
    try {
      outcome = { kind: "answered", value: run() };
    } catch (thrown) {
      outcome = { kind: "threw", failure: rendererFailureOf(thrown) };
    }
    const stored: StoreWrite[] = [];
    // [LAW:no-silent-failure] The first classified failure owns the outcome.
    // Each remaining finalizer still runs and contributes its own failure.
    const collect = (stage: TurnFinalizer, read: () => void): void => {
      try {
        read();
      } catch (thrown) {
        const failure = rendererFailureOf(thrown);
        if (outcome.kind === "answered") outcome = { kind: "threw", failure };
        else {
          const after = { stage, failure };
          outcome = {
            ...outcome,
            secondary:
              outcome.secondary === undefined
                ? [after]
                : [...outcome.secondary, after],
          };
        }
      }
    };

    for (const store of storeOrder)
      collect(store, () => stored.push(...stores[store].drain()));
    collect("subscriptions", () =>
      declare(
        event.kind === "config" ||
          (event.kind === "context" && event.handoff !== undefined) ||
          (event.kind === "click" && event.coldConfig !== undefined),
      ),
    );
    // [LAW:one-source-of-truth] The wake has its own collector. A failed
    // subscription declaration leaves the last one standing and the next
    // due turn still receives the current tick.
    collect("wake", () => {
      wake = earliestOf([time.next(), menuIdle.next(), feeds.next()]);
    });
    // [LAW:no-ambient-temporal-coupling] The declaration's lifetime ends in
    // the close-views turn even if an earlier finalizer failed.
    if (event.kind === "close-views")
      collect("release-subscriptions", () =>
        runInAction(() => declaration.release()),
      );

    return { outcome, subscriptions, wake, stored };
  };

  return {
    answer: async (input) =>
      turnLog.during(() =>
        time.during(input, () => {
          const record: RequestFacts = [];
          const effects: Effect[] = [];
          const frames: PushedFrame[] = [];
          const { event } = input;
          using feedsReport = wireVersion >= 36 ? feeds.reporting() : undefined;
          const order = input.presentation?.order;
          using idle =
            order === undefined
              ? undefined
              : menuIdle.reporting((session) => {
                  parts.renderCache.presentations.idleMoved(session, order);
                });
          const { outcome, ...declaration } = ending(event, () => {
            for (const { session, resume, revision, bases } of input
              .presentation?.sessions ?? []) {
              if (resume)
                parts.renderCache.resumePresentation(
                  resume,
                  revision,
                  parts.edits.view.revision(resume.session),
                );
              parts.renderCache.offeredPresentation(session, bases);
            }
            return isCommand(event)
              ? command(event)
              : notify(
                  event,
                  record,
                  effects,
                  frames,
                  prepareFor(input.presentation),
                  input.feedResumes,
                );
          });
          const feedUpdates = feedsReport?.updates();
          return {
            ...(feedUpdates?.length && { feedUpdates }),
            ...(outcome.kind === "answered"
              ? {
                  kind: "answered" as const,
                  ...(outcome.value === undefined
                    ? {}
                    : { reply: outcome.value }),
                }
              : outcome),
            effects,
            record,
            frames,
            ...(idle?.changes.length && { idle: idle.changes }),
            ...declaration,
          };
        }),
      ),
  };
}

// The sessions whose idle period has run out by the turn's tick, their menus
// closed as the ✕ does, by the session's live context.
// [LAW:no-silent-failure] A close that throws is said with its session, and
// the others close all the same: the session's period begins again
// (`MenuIdle.due`), so its close is tried a timeout later, never at once.
function closeIdleMenus(
  parts: MainRendererParts,
  effects: Effect[],
  busy: ReadonlySet<SessionId>,
): void {
  for (const { session, idle } of parts.menuIdle.due(parts.time.tick, busy)) {
    try {
      parts.verbs.closeIdle(
        session,
        parts.worldStates.contextOf(session),
        idle,
        effects,
      );
    } catch (thrown) {
      const failure = rendererFailureOf(thrown);
      // A close the daemon's close cut off is a refusal, as a click's is.
      parts.turnLog.add(
        failure.kind === "closing" ? "info" : "error",
        `menu-idle: close failed (session=${session}): ${failure.detail}`,
      );
    }
  }
}

// [LAW:single-enforcer] The main renderer is built from its supplied state.
export function mainRendererOf(
  inputs: RendererBoot,
  identifyCompile?: StateDeps["identifyCompile"],
  wireVersion: number = RENDERER_WIRE_VERSION,
): RendererConstruction {
  const turnLog = new TurnLog();
  return turnLog.during<RendererConstruction>(() => {
    try {
      return {
        kind: "built",
        renderer: build(inputs, turnLog, identifyCompile, wireVersion),
      };
    } catch (thrown) {
      return { kind: "refused", failure: rendererFailureOf(thrown) };
    }
  });
}

function build(
  inputs: RendererBoot,
  turnLog: TurnLog,
  identifyCompile: StateDeps["identifyCompile"],
  wireVersion: number,
): SessionRenderer {
  // [LAW:one-source-of-truth] Replay uses the ownership contract of the
  // recorded wire. Live construction always selects the current contract.
  const capacity: CapacityOwner = wireVersion < 29 ? "renderer" : "host";
  // Configs compiled by this renderer determine which action values it accepts.
  const gates = createGates();
  // [LAW:effects-at-boundaries] The renderer's one face of time: the readings
  // each input carries, and the work held for a later `due`.
  const time = new TurnTime();
  const now = () => time.at;
  const log = turnLog.add;
  const store = new SessionState(
    inputs.stored.sessions,
    capacity === "host" ? "host" : undefined,
  );
  const edits: EditTransactions = new EditTransactions(
    store,
    log,
    wireVersion >= 32,
    inputs.stored.drafts,
    (origin) =>
      renderCache.holdsConfig(origin) ? renderCache.snapshotFor(origin) : null,
  );
  // [LAW:one-source-of-truth] Every reader takes the session as its open
  // edit shows it.
  const sessionState = edits.view;
  const settingsHistory = new SettingsHistory(
    store,
    log,
    inputs.stored.history,
    capacity,
  );
  let minted = 0;
  const mint = (): EffectId => ++minted as EffectId;
  const configWrites = new ConfigWrites(mint);
  // [LAW:single-enforcer] A failed act of a session's, on its bar the way its
  // click's own failure is.
  const actFailed = (session: SessionId, reason: string): void =>
    holdClickError(sessionState, session, reason, now());
  const acts = new ActsOnTheirWay(mint, actFailed);
  const navigationHistory = new NavigationHistory(
    wireVersion >= 31,
    inputs.stored.navigation,
  );
  const worldStates = new WorldStates();
  const renderCache = new RenderCache<SessionSource, CheckedRenderRequest>(
    {
      clock: time.clock,
      sourceTime: wireVersion < 35 ? time.clock.now : undefined,
      locations: inputs.locations,
      region: inputs.region,
      identifyCompile,
      sessionState: edits.view,
      editRevision: (origin, sid) => edits.revision(origin, sid),
      currentRequest: (session) => worldStates.requestOf(session),
      log,
      gates,
      // [LAW:single-enforcer] What every session's view draws from: its payload
      // composed over its world state, its request, its picks and its
      // histories' depths.
      source: sessionSource({
        sessionState: edits.view,
        worldStates,
        home: inputs.locations.home,
        history: (sessionId) => edits.depth(sessionId, settingsHistory),
        // Measured against the gate of the config the view draws with.
        navigation: (sessionId, config) =>
          (edits.draft(sessionId)?.navigation ?? navigationHistory).depth(
            sessionId,
            sessionState,
            {
              gate: gates.state.gateFor(config),
            },
          ),
      }),
    },
    {
      budgetBytes: () => renderCacheBudget(inputs.memoryLimitBytes),
      observers: {
        // [LAW:no-silent-failure] Every config (re)load's outcome lands in
        // daemon.log with its cause — the operator's only record of why a load
        // ran, and whether a save was picked up cleanly, kept rendering
        // last-known-good behind an error, or resolved to a different file.
        onReload: (entry, sessions, cause, settled) => {
          log("info", configLoadedLine(entry, cause, settled));
          // A reload changes the bar of every session drawn from the entry,
          // even one that failed and kept the old config: its indicator says so.
          for (const sessionId of sessions)
            feeds.wake(sessionId, "reload", time.tick);
        },
        // [LAW:single-enforcer] What a session's view draws from moved: its
        // feed's next frame is brought forward, whatever moved it: a request's
        // facts, a refresh landing after its deadline, a source publishing, a
        // pick. The dump link, which no view holds, wakes the same way.
        onViewChanged: (sessionId) => feeds.wake(sessionId, "data", time.tick),
      },
    },
  );
  const { menuIdle } = renderCache.presentations;
  // [LAW:no-ambient-temporal-coupling] Each open feed's pin, from its open
  // to its close: the view's hold and the reaction that wakes the feed when
  // the session's state moves, so the reaction lives exactly as long as the
  // feed that hears it.
  const pin = (sessionId: SessionId): (() => void) => {
    const unhold = renderCache.pin(sessionId);
    const unwatch = reaction(
      () => edits.view.revision(sessionId),
      () => feeds.wake(sessionId, "state", time.tick),
    );
    return () => {
      unwatch();
      unhold();
    };
  };
  const feeds: Feeds = new Feeds({
    draw: (sessionId, lanes, fps, readings, laneFeeds, prepare) =>
      renderFrames(parts, sessionId, lanes, fps, readings, laneFeeds, prepare),
    pin,
    log,
    periods: FEED_PERIODS,
  });
  const parts: RendererParts = {
    time,
    sessionState: edits.view,
    renderCache,
    worldStates,
    feeds,
  };
  const verbCtx: DaemonVerbContext = {
    gates,
    sessionState,
    snapshotFor: (origin) => renderCache.snapshotFor(origin),
    locations: inputs.locations,
    configWrites,
    clickLanded: (sessionId) => menuIdle.clicked(sessionId, time.tick),
    log,
    acts,
    now,
    history: settingsHistory,
    edits,
    editViewChanged: (sid) => renderCache.refreshEditedView(sid),
    navigation: navigationHistory,
    // The config of the entry the session's renders draw from, brought up to
    // what was offered to it (`getOrCreate`), so a save compares against the
    // config the bar draws next, never one a newer offer replaced.
    configFor: (origin, sid) =>
      renderCache.getOrCreate(origin, sid).state.config,
    // The storage folders of the same entry `configFor` reads the config of.
    sourcesFor: (origin) => renderCache.getOrCreate(origin).state.sources,
    diagnosticCopy: (sessionId, by, key) =>
      renderCache.drawnCopy(sessionId, by, key),
  };
  const core = mainRenderer(
    {
      ...parts,
      turnLog,
      menuIdle,
      feeds,
      verbs: verbsOver(verbCtx),
      edits,
      mint,
      acts,
      configWrites,
      sessionStats: () => store.stats(),
    },
    {
      "session-state": store,
      "settings-history": settingsHistory,
      navigation: navigationHistory,
      draft: edits,
    },
    wireVersion,
  );
  let revision = inputs.sessionRevision;
  return {
    answer: (input) => {
      settingsHistory.beginInput();
      navigationHistory.beginInput();
      return core.answer(input);
    },
    observe: (commit) =>
      turnLog.during(() =>
        time.during(commit, () => {
          if (commit.revision !== revision + 1)
            throw new Error(
              `session revision ${commit.revision} follows ${revision}`,
            );
          // Validate relative moves against the last accepted stacks before
          // publishing any part of the transaction to a MobX derivation.
          const staged = new Map<SessionId, SessionHistory>();
          const histories: SessionHistory[] = [];
          for (const write of commit.writes) {
            if (write.kind !== "steps") continue;
            const before =
              staged.get(write.key) ?? settingsHistory.beforeCommit(write.key);
            const next = write.edits.reduce(historyAfter, before);
            staged.set(write.key, next);
            histories.push(next);
          }
          const navigation = stageNavigation(commit.writes, (key) =>
            navigationHistory.beforeCommit(key),
          );
          const applyDrafts = edits.prepare(
            commit.writes.filter((w) => w.store === "draft"),
          );
          return feeds.observe(
            () =>
              runInAction(() => {
                let at = 0;
                for (const write of commit.writes) {
                  if (write.store === "navigation" || write.store === "draft")
                    continue;
                  else if (write.store === "session-state")
                    store.observe(write);
                  else if (write.kind === "heard")
                    settingsHistory.observeHearing(write.key);
                  else settingsHistory.observe(write.key, histories[at++]!);
                }
                for (const [key, timeline] of navigation)
                  navigationHistory.observe(key, timeline);
                const refreshed = applyDrafts();
                revision = commit.revision;
                for (const sid of refreshed) {
                  renderCache.refreshEditedView(sid);
                  // A passive peer can hear an entire edit without ever
                  // owning this session's view. Release its local revision
                  // when the edit ends, just as a view retirement would.
                  if (worldStates.contextOf(sid) === null) edits.retire(sid);
                }
              }),
            wireVersion >= 36,
          );
        }),
      ),
  };
}

// [LAW:dataflow-not-control-flow] The debug projection samples whatever DSL
// state the cache currently holds. With cache keys scoped on (projectDir, cwd)
// and the debug request carrying neither, it samples the most recently
// rendered session's view — sufficient for `debug vars`, `debug segments`,
// `debug config` against the active workload. latestView reads existing views
// only; it does NOT open one, so debug introspection never stands up a new
// cache entry tied to the daemon's own process.cwd().
// [LAW:carrying-cost] Lazy per-segment serialization: the cache
// stores StripCell arrays (cheap, written by drawDsl), and only the `segments`
// projection needs strings, so a normal render pays no serializer cost.
function debugOf(
  cache: RenderCache<SessionSource, CheckedRenderRequest>,
  what: DebugWhat,
): DebugSnapshot {
  const view = cache.latestView();
  const frame =
    what === "segments" && view !== null
      ? cache.presentations.latestLayout(
          view.sessionId,
          view.presentationTargets,
        )
      : undefined;
  return buildDebugSnapshot(
    what,
    view === null
      ? null
      : {
          store: view.store,
          registry: view.registry,
          config: view.state.config,
          compiled: view.state.compiled,
          lastRenderBySegment:
            frame !== undefined
              ? serializeSegmentCells(
                  frame.segments,
                  view.state.config.globals.colorCompatibility ??
                    floorOf("colorCompatibility"),
                )
              : EMPTY_RENDER_MAP,
        },
  );
}
