// The main renderer, in process: today's request answer behind the renderer
// interface (src/renderer-interface/interface.ts). A `context` turn records
// the session's context and opens its view there, so its output names what
// the view reads, and the request's one draw follows it. A `config` turn hands in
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

import {
  answerRequest,
  deliver,
  openSession,
  contextFacts,
  renderFrame,
  windowFrame,
  retireSession,
  viewLanes,
  type Delivery,
  type RendererParts,
} from "./draw-bar.js";
import type { LocalDisplay } from "../dsl/render.js";
import { observeTransition } from "./settings-presentation.js";
import {
  POLLS_RETIRED,
  pollUntil,
} from "../renderer-interface/poll-validity.js";
import { TurnTime } from "./turn-time.js";
import { TurnLog } from "./turn-log.js";
import { runEach } from "../utils/run-each.js";
import { FEED_PERIODS, Feeds } from "./feeds.js";
import type { SwitchAnimation } from "../config/animation-settings.js";
import type { DeclaredLane } from "../config/lanes.js";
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
import type {
  StoreWrite,
  StoredSession,
} from "../renderer-interface/stored-state.js";
import {
  unknownsIn,
  type UnknownAt,
} from "../renderer-interface/unknowns-in.js";
import { originKey, type RenderOrigin } from "../config-hint.js";
import type { ConfigSnapshot } from "../config/config-snapshot.js";
import type {
  DebugSnapshot,
  DebugWhat,
} from "../daemon/foundations/debug-types.js";
import { holdClickError } from "../daemon/foundations/click-error.js";
import { floorOf } from "../config/globals-fields.js";
import { EditTransactions } from "./edit-transaction.js";
import { SessionState } from "./session-state.js";
import { SettingsHistory } from "./settings-history.js";
import { NavigationHistory } from "./navigation-history.js";
import { ActsOnTheirWay } from "./acts.js";
import { WorldStates, type TakenRequest } from "./world-states.js";
import { sessionSource, type SessionSource } from "./session-source.js";
import {
  configLoadedLine,
  RenderCache,
  renderCacheBudget,
  wholeBarOf,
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
  type Effect,
  type TurnFailure,
  type TurnFinalizer,
  type EffectId,
  type Event,
  type Notification,
  type PushedFrame,
  type ReplyTo,
  type Renderer,
  type RendererBoot,
  type RendererConstruction,
  type Subscriptions,
} from "../renderer-interface/interface.js";
import { ConfigWrites } from "./config-writes.js";
import type { ByteCount } from "../daemon/foundations/memory-limit.js";
import { Kept } from "../var-system/store.js";
import { compareStructural, computed, reaction, runInAction } from "mobx";
import type { SessionId } from "../daemon/foundations/session-id.js";
import { StoredMoves } from "./stored-moves.js";

// How a turn ended, apart from what it returned.
type Ended<T> = { readonly kind: "answered"; readonly value: T } | TurnFailure;

type CommandKind = Command["kind"];
type CommandByKind = {
  [K in CommandKind]: Extract<Command, { readonly kind: K }>;
};
type ReplyByKind = { [K in CommandKind]: ReplyTo<K> };

// [LAW:one-type-per-behavior] Each store of a session's state the renderer
// holds, as a turn reaches it: the turn's writes are what moved since the
// last drain.
interface HeldStore {
  drain(): readonly StoreWrite[];
}
type Stores = Readonly<Record<StoreWrite["store"], HeldStore>>;

export function mainRenderer(
  parts: MainRendererParts,
  stores: Stores,
  attach?: AttachedDisplay["attach"],
): Renderer {
  const { time, turnLog, feeds, menuIdle } = parts;
  let retirements = parts.renderCache.presentations.retirements;
  // [LAW:single-enforcer] What each present's frame records once it reached
  // its client, held from the turn that returned it until its one
  // `effect-done`: the host settles every present it is handed, so this
  // holds only presents still on their way.
  const deliveries = new Map<EffectId, Delivery>();
  const prepare = (delivery: Delivery): EffectId => {
    const id = parts.mint();
    deliveries.set(id, delivery);
    return id;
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
      snapshot: debugOf(
        parts.renderCache,
        what,
        parts.settingsAnimation !== false,
        parts.settingsSchema,
      ),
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

  // [LAW:single-enforcer] Where a config the host offers lands: in the
  // render cache, and in every open edit of its origin, which previews over
  // the latest offer whether the edit opened in this renderer or was handed
  // to it. The views drawing either follow as the turn ends (`settleViews`).
  const configured = (origin: RenderOrigin, config: ConfigSnapshot): void =>
    runEach([
      () => parts.renderCache.configure(origin, config),
      () => parts.edits.configured(origin, config),
    ]);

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
          const { origin, config, retained } = offer;
          // [LAW:no-ambient-temporal-coupling] The latest offer is recorded
          // whatever building the retained input threw, since the host does
          // not send it again.
          runEach([
            () => {
              if (typeof retained !== "object") return;
              parts.renderCache.configure(origin, retained);
              parts.renderCache.getOrCreate(origin);
            },
            () => configured(origin, config),
          ]);
        };
        // The feeds first: a watched session's feed pins its view before
        // the view opens. Each session opens as its `context` would, so one
        // at an origin the renderer holds no config for waits for it, and
        // each whatever another's opening, its offer, or a feed, threw.
        runEach([
          () => feeds.view(event.viewers, time.tick),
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
        return;
      }
      case "context": {
        const { context, worldState, startup } = event;
        const session = context.sighting.sessionId;
        const previous = parts.worldStates.contextOf(session);
        const origin = context.requested;
        // [LAW:one-source-of-truth] A view cannot observe a new context
        // while it is still bound to the previous origin's config.
        runInAction(() => {
          parts.worldStates.open(context, worldState, startup);
          // Its facts as this renderer took it.
          contextFacts(parts.worldStates.requestOf(session), record);
          noteFacts(record, { encoding: context.encoding });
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
        parts.configWrites.offer(event.origin, () =>
          runEach([
            () => configured(event.origin, event.config),
            ...sessions.map(openWaiting),
          ]),
        );
        return;
      }
      case "request": {
        // [LAW:one-source-of-truth] The request supplies its own presentation
        // and reply slot. The current session record supplies what is drawn.
        const current = parts.worldStates.requestOf(
          event.context.sighting.sessionId,
        );
        // [LAW:no-silent-failure] The host settles this request's answer in
        // this turn, so it sends one only once the origin's config is held.
        // Checked here, before a present is minted, because a session drawing
        // its edit draft loads without asking for the delivery.
        if (!parts.renderCache.holdsConfig(current.requested))
          throw new Error(
            `config is pending for session ${JSON.stringify(current.sighting.sessionId)}`,
          );
        const { frame, delivery, displayedEvents, trouble } = answerRequest(
          parts,
          current,
          event.context.hints,
          record,
        );
        // Its answer opened the session's view, so it waits for none.
        opening.delete(current.sighting.sessionId);
        effects.push({
          kind: "present",
          id: prepare(delivery),
          session: event.context.sighting.sessionId,
          surface: "statusline",
          request: event.id,
          frame,
          displayedEvents,
          trouble,
        });
        return;
      }
      case "world-state":
        if (!parts.worldStates.take(event.worldState))
          record.push(["world-state", "no-live-session"]);
        return;
      case "session-config":
        // [LAW:dataflow-not-control-flow] The settings are session state, so
        // every view that reads one redraws as it does for a click's write.
        // [LAW:nothing-unseen] A layer heard for a session already let go of
        // changes nothing here, and the turn says so.
        if (!parts.stored.configured(event.session, event.text))
          record.push(["session-config", "not-held"]);
        feeds.wake(event.session, "interaction", time.tick);
        return;
      case "session-removed":
        // [LAW:single-enforcer] What writes a session's stored state outside
        // a click (its menus' idle close) ends with it, so nothing writes a
        // session this renderer no longer holds.
        parts.menuIdle.retire(event.session);
        feeds.wake(event.session, "interaction", time.tick);
        return;
      case "retire":
        opening.delete(event.session);
        parts.menuIdle.retire(event.session);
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
            `effect-done received for effect ${event.of}, which is not a pending presentation, change, or action`,
          );
        deliveries.delete(event.of);
        if (event.outcome.kind === "ok") {
          const accepted = deliver(parts, delivery);
          if (accepted && delivery.pollUntil !== undefined)
            record.push(pollUntil(delivery.pollUntil));
          if (
            delivery.candidate.by === "feed" &&
            accepted !== null &&
            accepted.faults !== null
          )
            record.push(["surface", "feed"], ["faults", accepted.faults]);
        }
        return;
      }
      case "click": {
        const { click } = event;
        const view =
          click.scope === "session"
            ? parts.worldStates.contextOf(click.session)
            : null;
        // An open view always needs its config, even when the host has
        // no context. Only a report to this host makes its pane live.
        const reported = click.scope === "session" ? event.context : null;
        // A view shares its config with every process showing this conversation.
        // The terminal for a press belongs to the process that drew its link.
        const context =
          reported?.live && view ? { ...view, live: reported.live } : reported;
        const binding = context ?? view;
        if (binding !== null) {
          const { origin } = binding.durable;
          // [LAW:no-ambient-temporal-coupling] The writer owns this turn's
          // verdict. A click can never resume in another writer's turn.
          if (event.coldConfig !== undefined) {
            const offered = event.context?.durable.origin;
            // [LAW:single-enforcer] A cold click's config lands where every
            // offer does, so an open edit of its origin previews over it.
            if (
              offered !== undefined &&
              originKey(offered) === originKey(origin)
            )
              configured(origin, event.coldConfig);
          }
          if (!parts.renderCache.holdsConfig(origin))
            throw new Error(
              `no configuration for this click's origin ${originKey(origin)}`,
            );
          // [LAW:one-source-of-truth] An open edit is of the origin its
          // session renders, wherever the renderer learns that origin: an
          // edit handed in for another is discarded, as a context's would.
          if (parts.edits.moved(binding.session, origin))
            parts.renderCache.retireSession(binding.session);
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
        feeds.view(event.viewers, time.tick);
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
          // A close can let a level view go: the frames drawn next draw the
          // entry the session is drawn from now.
          () => parts.renderCache.settleViews(),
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
  let observed:
    | { animations: ReadonlyMap<SessionId, SwitchAnimation> }
    | undefined;
  const laneDeclaration = computed(
    () => {
      // [LAW:one-source-of-truth] Named by the same open views: a session whose
      // view closes stops being named, so its lane goes. Each lane comes
      // from the view, or from the last returned plan for a draft whose
      // committed config is not held.
      const lanes: Record<SessionId, DeclaredLane> = {};
      const animations = new Map<SessionId, SwitchAnimation>();
      const unprepared = new Map<string, RenderOrigin>();
      for (const session of Object.keys(sources.get()) as SessionId[]) {
        const editing = parts.edits.draft(session) !== null;
        let committed = null;
        if (editing) {
          const { requested } = parts.worldStates.requestOf(session);
          // [LAW:no-ambient-temporal-coupling] A draft's preview is alive
          // while its committed config is not held. Keep its last committed
          // lane until the host supplies that config again.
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
            if (held !== undefined) {
              lanes[session] = held;
              const animation = observed?.animations.get(session);
              if (animation) animations.set(session, animation);
            }
            continue;
          }
          committed = { settings: parts.edits.committed, state };
        }
        const declared = viewLanes(parts, session, committed);
        if (declared !== null) {
          lanes[session] = declared.declaration;
          animations.set(session, declared.animation);
        }
      }
      return { lanes, animations, unprepared: [...unprepared.values()] };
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
    const { lanes, unprepared, animations } = laneDeclaration.get();
    return {
      plan: {
        sources: sources.get(),
        managedFolders: managedFolders.get(),
        lanes,
        configs: configOrigins.get(),
        configSelections: configSelections.get(),
      },
      unprepared,
      animations,
    };
  });
  // [LAW:no-ambient-temporal-coupling] A single click can choose both
  // renderer and motion. The old drawing predates that choice.
  attach?.(
    (session, readings, pointer) =>
      windowFrame(parts, session, readings, pointer),
    (session) => observed?.animations.get(session),
  );
  // [LAW:no-ambient-temporal-coupling] An offered delivery still needs
  // pruning if collection throws and the next turn retains the same origins.
  let pruneOwed = false;
  const declare = (event: Event): void => {
    pruneOwed ||=
      event.kind === "config" ||
      (event.kind === "click" && event.coldConfig !== undefined);
    // [LAW:single-enforcer] The views follow what this turn moved before the
    // declaration names them, so it names the entries they draw now.
    parts.renderCache.settleViews();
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
    if (next !== observed || (event.kind === "context" && event.startup)) {
      parts.worldStates.previews.discardMoved(
        subscriptions.lanes,
        next.plan.lanes,
      );
      parts.worldStates.selectStartupLanes(next.plan.lanes);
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
    collect("subscriptions", () => declare(event));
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
          // [LAW:nothing-unseen] What each hand-off brought, so a session
          // whose edit or Back steps did not come back reads apart from one
          // whose files held none. Said after what the turn records, whose
          // event a reader finds by its first field.
          const handed: RequestFacts = [];
          const { event } = input;
          const { outcome, ...declaration } = ending(event, () => {
            // [LAW:one-source-of-truth] The input's move is made before
            // anything the turn does can throw, by the two lists the host's
            // ledger moved by, so the renderer holds what the host counts
            // it as holding.
            for (const session of input.released)
              parts.stored.released(session);
            for (const { session, stored } of input.handed)
              handed.push([
                "handedState",
                `${session}:${parts.stored.handed(session, stored)}`,
              ]);
            return isCommand(event)
              ? command(event)
              : notify(event, record, effects, frames);
          });
          const retired = parts.renderCache.presentations.retirements;
          if (retirements !== retired) record.push(POLLS_RETIRED);
          retirements = retired;
          return {
            ...(outcome.kind === "answered"
              ? {
                  kind: "answered" as const,
                  ...(outcome.value === undefined
                    ? {}
                    : { reply: outcome.value }),
                }
              : outcome),
            effects,
            record: [...record, ...handed],
            frames,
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
export type WindowReader = (
  session: Parameters<typeof windowFrame>[1],
  readings: Parameters<typeof windowFrame>[2],
  pointer: Parameters<typeof windowFrame>[3],
) => ReturnType<typeof windowFrame>;
export type SwitchChoice = (session: SessionId) => SwitchAnimation | undefined;
export interface AttachedDisplay extends LocalDisplay {
  readonly attach: (read: WindowReader, choice: SwitchChoice) => void;
}

export function mainRendererOf(
  boot: RendererBoot,
  display?: AttachedDisplay,
  settingsChanged?: DaemonVerbContext["settingsChanged"],
): RendererConstruction {
  try {
    return {
      kind: "built",
      renderer: build(bootedOf(boot), display, settingsChanged),
    };
  } catch (thrown) {
    return { kind: "refused", failure: rendererFailureOf(thrown) };
  }
}

// What a renderer keeps of its boot: the stores it builds, empty until the
// host hands each session in, the boot's places, region and render budget,
// and what in it this build has no form for.
interface Booted {
  readonly hostClock?: string;
  readonly nativeWindowSupported?: true;
  readonly settingsAnimation: boolean;
  readonly settingsSchema: number;
  readonly settingsTransactions: boolean;
  readonly store: SessionState;
  readonly settingsHistory: SettingsHistory;
  readonly locations: RendererBoot["locations"];
  readonly region: RendererBoot["region"];
  readonly budgetBytes: ByteCount;
  readonly unknownBoot: readonly UnknownAt[];
}

// [LAW:one-source-of-truth] The renderer is built from what this keeps of
// its boot, so no closure it makes can name the boot and hold it for the
// renderer's life. Its stores start empty: each session's stored state is
// handed in with the input that names it.
function bootedOf(boot: RendererBoot): Booted {
  const store = new SessionState();
  return {
    store,
    settingsHistory: new SettingsHistory(store),
    hostClock: boot.hostClock,
    nativeWindowSupported: boot.nativeWindowSupported,
    settingsAnimation: boot.settingsReels === true,
    settingsSchema: boot.settingsSchema ?? 1,
    settingsTransactions: boot.settingsTransactions === true,
    locations: boot.locations,
    region: boot.region,
    budgetBytes: renderCacheBudget(boot.memoryLimitBytes),
    // Each at its place in the line that carried the boot.
    unknownBoot: unknownsIn({ boot }),
  };
}

function build(
  booted: Booted,
  display?: AttachedDisplay,
  settingsChanged?: DaemonVerbContext["settingsChanged"],
): Renderer {
  const { store, settingsHistory } = booted;
  const turnLog = new TurnLog();
  // [LAW:effects-at-boundaries] The renderer's one face of time: the readings
  // each input carries, and the work held for a later `due`.
  const time = new TurnTime();
  const now = () => time.at;
  const log = turnLog.add;
  const edits = new EditTransactions(store, log, booted.settingsTransactions);
  // [LAW:one-source-of-truth] Every reader takes the session as its open
  // edit shows it.
  const sessionState = edits.view;
  let minted = 0;
  const mint = (): EffectId => ++minted as EffectId;
  const configWrites = new ConfigWrites(mint, booted.settingsTransactions);
  // [LAW:single-enforcer] A failed act of a session's, on its bar the way its
  // click's own failure is.
  const actFailed = (session: SessionId, reason: string): void =>
    holdClickError(sessionState, session, reason, now());
  const acts = new ActsOnTheirWay(mint, actFailed);
  const navigationHistory = new NavigationHistory(new StoredMoves());
  const worldStates = new WorldStates(log);
  const renderCache = new RenderCache<SessionSource, TakenRequest>(
    {
      clock: time.clock,
      locations: booted.locations,
      region: booted.region,
      sessionState: edits.view,
      editRevision: (origin, sid) => edits.revision(origin, sid),
      currentRequest: (session) => worldStates.requestOf(session),
      log,
      // [LAW:single-enforcer] What every session's view draws from: its payload
      // composed over its world state, its request, its picks and its
      // histories' depths.
      source: sessionSource({
        nativeWindowSupported: booted.nativeWindowSupported,
        sessionState: edits.view,
        worldStates,
        home: booted.locations.home,
        log,
        history: (sessionId) => edits.depth(sessionId, settingsHistory),
        // Measured against the gate of the config the view draws with.
        navigation: (sessionId, config) =>
          (edits.draft(sessionId)?.navigation ?? navigationHistory).depth(
            sessionId,
            sessionState,
            {
              gate: config.gates.state,
            },
          ),
      }),
    },
    {
      budgetBytes: booted.budgetBytes,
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
      // [LAW:single-enforcer] A feed's pin is its life: releasing it is the
      // one moment the feed stops drawing, so its drawn copies retire with it.
      renderCache.stopDrawing(sessionId, "feed");
      unhold();
    };
  };
  const feeds: Feeds = new Feeds({
    draw: (
      sessionId,
      fps,
      readings,
      following,
      laneFeeds,
      pointer,
      prepare,
      inputs,
    ) =>
      renderFrame(
        parts,
        sessionId,
        fps,
        readings,
        following,
        laneFeeds,
        pointer,
        prepare,
        inputs,
      ),
    pin,
    log,
    periods: FEED_PERIODS,
  });
  const parts: RendererParts = {
    display,
    time,
    sessionState: edits.view,
    renderCache,
    worldStates,
    feeds,
    unknownBoot: booted.unknownBoot,
    hostClock: booted.hostClock,
    settingsAnimation: booted.settingsAnimation,
    settingsTransactions: booted.settingsTransactions,
    sessionConfigProblems: (session) => store.configProblems(session),
  };
  const verbCtx: DaemonVerbContext = {
    preview: (session, request) => {
      worldStates.previews.play(session, request);
      // Replay is a new interaction even when every menu value is unchanged.
      feeds.wake(session, "interaction", time.tick);
    },
    tick: () => time.tick,
    sessionState,
    snapshotFor: (origin) => renderCache.snapshotFor(origin),
    locations: booted.locations,
    configWrites,
    settingsChanged,
    observeSettings: (sid, origin, snapshot, receipt, animate, ruleSeeds) =>
      observeTransition(
        edits.view,
        renderCache.presentations,
        sid,
        origin,
        snapshot,
        receipt,
        { at: time.at, tick: time.tick },
        booted.hostClock,
        animate,
        log,
        ruleSeeds,
      ),
    settingsTransactions: booted.settingsTransactions,
    settingsSchema: booted.settingsSchema,
    acceptSessionConfig: (sid, text) => {
      store.configured(sid, text);
    },
    clickLanded: (sessionId) => menuIdle.clicked(sessionId, time.tick),
    log,
    acts,
    now,
    history: settingsHistory,
    edits,
    navigation: navigationHistory,
    // The config of the entry the session's renders draw from, brought up to
    // what was offered to it (`getOrCreate`), so a save compares against the
    // config the bar draws next, never one a newer offer replaced.
    configFor: (origin, sid) =>
      renderCache.getOrCreate(origin, sid).state.config,
    // The whole bar that entry is a level of, or the entry itself.
    wholeConfigFor: (origin, sid) =>
      wholeBarOf(renderCache.getOrCreate(origin, sid)),
    // The storage folders of the same entry `configFor` reads the config of.
    sourcesFor: (origin, sid) =>
      renderCache.getOrCreate(origin, sid).state.sources,
    diagnosticCopy: (sessionId, by, key) =>
      renderCache.drawnCopy(sessionId, by, key),
  };
  return mainRenderer(
    {
      ...parts,
      settingsSchema: booted.settingsSchema,
      turnLog,
      menuIdle,
      feeds,
      verbs: verbsOver(verbCtx),
      edits,
      mint,
      acts,
      configWrites,
      sessionStats: () => store.stats(),
      stored: {
        // [LAW:one-source-of-truth] Everything the session holds comes from
        // the host as it is handed, so a renderer that starts, or takes the
        // session over, draws what the last one left.
        handed: (session, stored) => {
          const { picks, config, history, navigation, edit } = stored;
          store.take(session, picks, config);
          settingsHistory.take(session, history);
          navigationHistory.take(session, navigation);
          const offered =
            edit !== null && renderCache.holdsConfig(edit.origin)
              ? renderCache.snapshotFor(edit.origin)
              : null;
          edits.take(session, edit, offered);
          // [LAW:types-are-the-program] One word for every stored part, so a
          // part added to the session fails to compile until it is said.
          const said: {
            readonly [K in keyof StoredSession]: (
              held: NonNullable<StoredSession[K]>,
            ) => string;
          } = {
            picks: () => "picks",
            config: () => "config",
            history: () => "history",
            navigation: ({ visits }) => `visits=${visits.length}`,
            edit: () =>
              offered === null ? "edit-over-pinned" : "edit-over-offer",
          };
          const took = (
            Object.keys(said) as Array<keyof StoredSession>
          ).flatMap(<K extends keyof StoredSession>(part: K) => {
            const held = stored[part];
            return held === null
              ? []
              : [said[part](held as NonNullable<StoredSession[K]>)];
          });
          return took.length === 0 ? "nothing" : took.join(",");
        },
        configured: (session, text) => store.configured(session, text),
        released: (session) => {
          store.release(session);
          settingsHistory.release(session);
          navigationHistory.release(session);
          edits.release(session);
        },
      },
    },
    {
      "session-state": store,
      // Its writes are made by the picks' drain, so it is drained after it.
      "session-config": { drain: () => store.drainConfigs() },
      "settings-history": settingsHistory,
      navigation: navigationHistory,
      edit: edits,
    },
    display?.attach,
  );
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
  cache: RenderCache<SessionSource, TakenRequest>,
  what: DebugWhat,
  settingsAnimation: boolean,
  settingsSchema: number | undefined,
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
          compiled: view.program.compiled,
          lastRenderBySegment:
            frame !== undefined
              ? serializeSegmentCells(
                  frame.segments,
                  view.state.config.globals.colorCompatibility ??
                    floorOf("colorCompatibility"),
                )
              : EMPTY_RENDER_MAP,
        },
    settingsAnimation,
    settingsSchema,
  );
}
