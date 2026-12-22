// [LAW:single-enforcer] The host's collector (docs/design/host-and-renderer.md
// §6): the one reader of every session's world. It keeps one record per
// session the host has had a request from, references the owners' entries that
// session reads (the built-in lanes at the keys its newest request names, and
// each plugin source its renderer subscribes to), stamps one world state from
// what they hold, and hands it to the renderer. A renderer declares nothing,
// references no lane and stamps nothing.
//
// [LAW:single-enforcer] One reader of every session's document, `documentOf`,
// called at the instant the renderer's mailbox slot comes up, never when the
// stamp lands. At most one world-state delivery waits per session per renderer.
// A stamp whose destination has a delivery waiting queues nothing, because that
// delivery reads the newest document at its slot. A stamp whose destination has
// none queues a fresh delivery, and each delivery's reader clears only its own
// mark.
//
// [LAW:no-ambient-temporal-coupling] The collector owns the session's
// lifetime: a session idle across a whole sweep, with no open feed and no
// turn in flight, is retired, and its record goes once the retire settles.

import { paneHint } from "../tmux-hint.js";
import { inspect } from "node:util";
import {
  compareStructural,
  computed,
  observable,
  observableRef,
  reaction,
  runInAction,
  type IComputedValue,
  type IObservableValue,
} from "mobx";
import {
  type DaemonFacts,
  type DisplayFacts,
  type WorldState,
  shortDigest,
} from "../facts/world-state.js";
import {
  type Subscription,
  type RequestId,
  type Subscriptions,
} from "../renderer-interface/interface.js";
import type { Timekeeper } from "../time.js";
import { instantAt, type Instant } from "../utils/instant.js";
import { References } from "../utils/references.js";
import type { DaemonLogger } from "../utils/logger.js";
import {
  failed,
  ok,
  type Failed,
  type Ok,
  type Outcome,
} from "../utils/outcome.js";
import { assembleFacts, failedStamp } from "./facts-assembly.js";
import {
  declareLanes,
  readingsOf,
  settledLanes,
  type DeclaredLanes,
  type LaneKeys,
  type Locator,
  type Readings,
  type RenderPayloadDeps,
} from "./readings.js";
import { type Subscribed } from "../renderer-interface/request-context.js";
import type { SessionSighting } from "./foundations/session-sighting.js";
import type { SessionId } from "./foundations/session-id.js";
import type { RendererName } from "./foundations/renderer-name.js";
import { judgeRun } from "./foundations/judge-run.js";
import type { SessionEnvironment } from "./foundations/session-env.js";
import { valueOf } from "../utils/logfmt.js";
import { noFormFor, UNKNOWN_TAG } from "../renderer-interface/unknown.js";
import type { CollectorStats } from "./foundations/stats-snapshot";

// [LAW:no-ambient-temporal-coupling] The collector's one timer, armed by the
// first session and stopped with the last: every interval it retires each
// session no request named since the interval before and no open feed draws,
// which releases its references, so an owner's period stops visiting a repo, pane
// or session file 2.5 to 5 minutes after the session's last request.
export const SESSION_SWEEP_MS = 150_000;

// What the collector hands a renderer of its own accord. A world state's
// `document` is read when its mailbox slot comes up, never earlier, and that
// read settles the delivery that asked for it (see `watch`).
export type HandedIn =
  | {
      readonly kind: "world-state";
      readonly session: SessionId;
      // [LAW:single-enforcer] The renderer this delivery is for, decided once by
      // `destination` when the stamp lands.
      readonly to: RendererName;
      readonly document: () => WorldState;
    }
  | { readonly kind: "retire"; readonly session: SessionId };

export interface CollectorDeps {
  // The owners every lane is read from, and the log for those whose owner
  // does not log.
  readonly owners: RenderPayloadDeps;
  readonly commandsReady?: (session: SessionId) => void;
  // What the host observes of each session's displays, observed: a move
  // restamps that session. A session names one agent for its whole life, so
  // its first sighting says whose footer bounds it.
  readonly displays: (sighting: SessionSighting) => DisplayFacts;
  // The daemon diagnostics every session's document carries. An observable
  // change restamps every session.
  readonly daemon: () => DaemonFacts;
  // [LAW:single-enforcer] The one decision of which renderer a session's world
  // state goes to. The host's routing answers it; the collector stamps it on each
  // delivery it queues.
  readonly destination: (session: SessionId) => RendererName;
  readonly clock: Pick<Timekeeper, "now" | "every" | "detach">;
  // [LAW:one-source-of-truth] Whether an open feed draws the session: the
  // frame feeds are the one record of who is watching.
  readonly watched: (session: SessionId) => boolean;
  // The host's one path to its renderer, for what the collector hands in
  // alone; it settles once the renderer's turn did, and the collector reads
  // nothing of how it ended.
  readonly deliver: (event: HandedIn) => Promise<unknown>;
  readonly log: DaemonLogger;
}

interface CollectedRequest<Context extends LaneKeys> {
  readonly context: Context;
  readonly environment: SessionEnvironment;
  readonly gitDirectory?: Outcome<string>;
}

// [LAW:one-source-of-truth] A declaration keeps its request beside the lanes
// read at its keys. The same request can configure a replacement renderer.
interface Declared<Context extends LaneKeys> extends CollectedRequest<Context> {
  readonly lanes: DeclaredLanes;
}

// What a declaration takes the session's references for: its keys and its
// subscriptions.
interface DeclaredFor<Context extends LaneKeys> {
  readonly session: SessionId;
  readonly request: CollectedRequest<Context>;
  readonly subscriptions: Subscribed;
}

// The session's latest document, the read it was stamped from, and the marks of
// the world-state deliveries waiting, one per renderer at most, each keyed by
// the renderer it is for. A mark is the delivery's own ticket, so a delivery
// that reads late clears only its own mark. The marks live with the record's
// stamps, so a record that is deleted or re-opened starts with none.
interface Stamped {
  document: WorldState;
  from: StampInputs;
  owed: Map<RendererName, DeliveryTicket>;
}

// One queued world-state delivery, compared by identity: a fresh object per
// delivery, so no field is needed to tell two deliveries for one renderer apart.
type DeliveryTicket = object;

// What a session reads: the references its declaration took, and what the owners
// hold at them.
interface Reader<Context extends LaneKeys> {
  readonly references: References;
  readonly declared: IObservableValue<Declared<Context>>;
  // [LAW:one-source-of-truth] The one read of the owners a request's stamp
  // and every landing's stamp take, so a request's stamp is not taken again
  // by the reaction its declaration wakes.
  readonly inputs: IComputedValue<StampInputs>;
}

// [LAW:types-are-the-program] A session the collector reads, or one whose
// retire is on its way to the renderer, which references nothing and reads nothing.
interface Live<Context extends LaneKeys> extends Reader<Context> {
  readonly kind: "live";
  readonly stop: () => void;
}
type Phase<Context extends LaneKeys> =
  | Live<Context>
  | { readonly kind: "retiring" };

interface SessionRecord<Context extends LaneKeys> {
  readonly session: SessionId;
  readonly stamped: Stamped;
  subscriptions: Subscribed;
  // The renderer's turns on the session still under way: each references the
  // session as an open feed does.
  turns: number;
  phase: Phase<Context>;
}

// What a stamp reads: what the session's owners read, or what stopped them
// reading (a derivation that throws is a stamp that did not complete, not a
// reaction that never ran), and the daemon's own facts, read apart from them,
// so owners that fail to read leave the daemon's facts current, and a move of
// the daemon's facts re-reads no owner.
interface StampInputs {
  readonly owners: Ok<Readings> | Failed;
  readonly displays: DisplayFacts;
  readonly daemon: DaemonFacts;
}

const locatorOf = ({
  context: { sighting, cwd, hints },
  environment,
  gitDirectory,
}: CollectedRequest<LaneKeys>): Locator => ({
  sighting,
  cwd,
  hints,
  environment,
  gitDirectory,
});

// [LAW:single-enforcer] A set is judged where it arrives, and only for the
// digests new to it: a run the session already subscribed keeps its verdict,
// so a request, which declares the set again, judges nothing.
const sourcesOf = (
  subscriptions: readonly Subscription[],
  prior: Subscribed,
): Subscribed => ({
  plugins: new Map(
    subscriptions.flatMap((s) =>
      s.kind === "plugin" ? [[s.source, s.folder] as const] : [],
    ),
  ),
  runs: new Map(
    subscriptions.flatMap((s) =>
      s.kind === "run"
        ? [
            [
              s.run.digest,
              prior.runs.get(s.run.digest) ?? judgeRun(s.run),
            ] as const,
          ]
        : [],
    ),
  ),
  env: namesOf(
    subscriptions.flatMap((s) => (s.kind === "env" ? [s.name] : [])),
  ),
  unknown: namesOf(
    subscriptions.flatMap((s) => (s.kind === UNKNOWN_TAG ? [s.named] : [])),
  ),
});

// Each name once, in one order, so two sets of names compare by position.
const namesOf = (names: readonly string[]): readonly string[] =>
  [...new Set(names)].sort();
const sameNames = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((name, i) => b[i] === name);

// [LAW:one-source-of-truth] A run is its digest, so two sets naming the same
// digests are the same set.
const sameSources = (a: Subscribed, b: Subscribed): boolean =>
  a.plugins.size === b.plugins.size &&
  [...a.plugins].every(([name, folder]) => b.plugins.get(name) === folder) &&
  a.runs.size === b.runs.size &&
  [...a.runs.keys()].every((digest) => b.runs.has(digest)) &&
  sameNames(a.env, b.env) &&
  sameNames(a.unknown, b.unknown);

// A live session's reads stop and its references close.
function release({
  stop,
  references,
}: Pick<Live<LaneKeys>, "stop" | "references">): void {
  stop();
  references.close();
}

export class Collector<Context extends LaneKeys = LaneKeys> {
  // [LAW:one-source-of-truth] Which sessions are read, each one's phase and
  // its latest stamp.
  private readonly records = observable.map<SessionId, SessionRecord<Context>>(
    undefined,
    { deep: false },
  );
  private stopSweep: (() => void) | null = null;
  // [LAW:single-enforcer] Each session's lifetime: every session a request
  // reads or a renderer was handed, read or not (a click on a retired
  // session, a late act's outcome), and whether a request, a click or a
  // hand-off named it since the last sweep. The sweep retires each one idle
  // across a whole sweep, so every session a renderer holds is let go of by
  // one rule on one timer. A session whose agent ended goes without waiting
  // for that timer, by the same retire (`ended`).
  // [LAW:types-are-the-program] `named` since the last sweep, `idle` across
  // one, or `ended` with its agent, retired as soon as no turn draws it.
  private readonly lifetimes = new Map<SessionId, "named" | "idle" | "ended">();

  constructor(private readonly deps: CollectorDeps) {}

  // [LAW:no-ambient-temporal-coupling] A changed request can introduce
  // commands just as the first one can. A late delivery of the old request
  // cannot start the new one's reads. If everyone hangs up, the last attempt
  // still releases the latest demand. An explicit warmup has no poll.
  private readonly polls = new Map<
    SessionId,
    {
      count: number;
      latest: number;
      // A first request holds no placement. A move keeps the released
      // placement visible to other sessions sharing the window list.
      placement?: { previous: Context | null };
      deferred: boolean;
    }
  >();

  pendingPlacement(session: SessionId) {
    return this.polls.get(session)?.placement;
  }

  beginPoll(context: Context, order: RequestId): (delivered: boolean) => void {
    const session = context.sighting.sessionId;
    const phase = this.records.get(session)?.phase;
    const poll = this.polls.get(session) ?? {
      count: 0,
      latest: 0,
      deferred: false,
    };
    const socket = paneHint(context.hints.tmux)?.socket;
    if (!poll.placement) {
      if (phase?.kind !== "live") poll.placement = { previous: null };
      else if (socket !== undefined) {
        const previous = phase.declared.get().context;
        if (socket !== paneHint(previous.hints.tmux)?.socket)
          poll.placement = { previous };
      }
    }
    poll.count++;
    // The socket accept order is also the order used by frameFeeds.note.
    // A slower body arriving last cannot release a newer placement.
    poll.latest = Math.max(poll.latest, order);
    this.polls.set(session, poll);
    return (delivered) => {
      if (this.polls.get(session) !== poll) return;
      if (--poll.count > 0 && (!delivered || order !== poll.latest)) return;
      this.polls.delete(session);
      const record = this.records.get(session);
      if (record?.phase.kind !== "live") return;
      if (poll.deferred) runInAction(() => this.redeclare(record));
      if (poll.placement) this.deps.commandsReady?.(session);
    };
  }

  private redeclare(record: SessionRecord<Context>): void {
    const { phase } = record;
    if (phase.kind === "live")
      phase.declared.set(
        this.declared(
          { ...record, request: phase.declared.get() },
          phase.references,
        ),
      );
  }

  // [LAW:one-source-of-truth] The daemon's facts, derived once for every
  // session, and moved only when what they say moved.
  private readonly daemon = computed(() => this.deps.daemon(), {
    equals: compareStructural,
  });

  // [LAW:single-enforcer] A request names the session's keys: they are
  // declared again and stamped in one action. The record's reaction runs when
  // the action ends, finds the read this stamp took, and hands in nothing
  // alone. A request for a retiring session makes it live again. Nothing is
  // returned: the document a renderer takes is read at its slot by
  // `documentOf`, never carried from here.
  requested(
    context: Context,
    environment: SessionEnvironment,
    gitDirectory?: Outcome<string>,
  ): void {
    const request = { context, environment, gitDirectory };
    const sessionId = context.sighting.sessionId;
    this.named(sessionId);
    runInAction(() => {
      const held = this.records.get(sessionId);
      if (held === undefined) {
        this.records.set(sessionId, this.open(sessionId, request));
        return;
      }
      const { phase } = held;
      if (phase.kind === "live")
        phase.declared.set(
          this.declared({ ...held, request }, phase.references),
        );
      const live = phase.kind === "live" ? phase : this.live(held, request);
      held.phase = live;
      this.stamp(held, live.inputs.get());
    });
    this.armSweep();
  }

  // [LAW:single-enforcer] `documentOf` is the one reader of a session's document
  // for anything handed to a renderer. The stamp alone reads and writes the
  // document it holds. A request references its session before its context is
  // queued. A renderer that holds the session keeps its record until its own
  // retire, which queues behind any delivery to that renderer. A delivery whose
  // record is gone fails its turn loudly.
  documentOf(session: SessionId): WorldState {
    const record = this.records.get(session);
    if (record === undefined)
      throw new Error(
        `no record of session ${JSON.stringify(session)} to read its document`,
      );
    return record.stamped.document;
  }

  // A click is a person's input naming the session, as a request is, so the
  // next sweep keeps it whatever the click's turn draws in the meantime. A
  // retiring session stays retiring: only a request reopens its reads.
  clicked(session: SessionId): void {
    if (this.lifetimes.get(session) === "idle")
      this.lifetimes.set(session, "named");
  }

  // A session handed to a renderer, whatever handed it: it lives until a
  // sweep finds it idle, read or not.
  handed(session: SessionId): void {
    this.named(session);
    this.armSweep();
  }

  // [LAW:one-source-of-truth] The aggregate of the renderers' subscriptions:
  // a session whose set moved is declared again, and one absent from them has
  // no plugin sources. A retiring session takes its set too, and references none
  // of it.
  subscribed(subscriptions: Pick<Subscriptions, "sources">): void {
    // A record's own keys only, so a session named like an inherited member
    // (`constructor`) is a key absent.
    const sources = new Map(
      Object.entries(subscriptions.sources) as Array<
        [SessionId, readonly Subscription[]]
      >,
    );
    // [LAW:no-silent-failure] A renderer subscribes only for sessions the host
    // handed it, and the host keeps a session's record until its retire
    // settles: a session with no record is the host's bug.
    for (const session of sources.keys()) {
      if (!this.records.has(session))
        this.deps.log(
          "error",
          `subscriptions name session ${JSON.stringify(session)}, which the collector has no record of`,
        );
    }
    runInAction(() => {
      for (const record of this.records.values()) {
        const next = sourcesOf(
          sources.get(record.session) ?? [],
          record.subscriptions,
        );
        if (sameSources(next, record.subscriptions)) continue;
        // [LAW:nothing-unseen] A refusal is logged once, as its run joins
        // the set; a set that keeps it says nothing more.
        for (const [digest, judged] of next.runs)
          if (
            judged.kind === "refused" &&
            !record.subscriptions.runs.has(digest)
          )
            this.deps.log(
              "warn",
              `run refused sid=${JSON.stringify(record.session)} digest=${shortDigest(digest)} reason=${valueOf(judged.reason)}`,
            );
        for (const kind of next.unknown)
          if (!record.subscriptions.unknown.includes(kind))
            this.deps.log(
              "warn",
              `subscription refused sid=${JSON.stringify(record.session)} kind=${valueOf(kind)} reason=${valueOf(noFormFor("daemon", "subscription", kind))}`,
            );
        record.subscriptions = next;
        this.redeclare(record);
      }
    });
  }

  // [LAW:no-ambient-temporal-coupling] A turn on a session references it for as
  // long as it runs, however long that is, so no sweep retires the session
  // under a turn still drawing it. Its release says nothing of activity: only
  // a request keeps a session past the next sweep, so a turn the collector's
  // own deliveries start never keeps a session nobody draws. Only a live
  // session is referenced: a retiring one has released its reads, and its record
  // goes once the retire settles, as one with no record has gone.
  referenceSession(session: SessionId): () => void {
    const record = this.records.get(session);
    if (record?.phase.kind !== "live") return () => {};
    record.turns++;
    return () => {
      record.turns--;
      if (this.lifetimes.get(session) === "ended") this.retireIdle(session);
    };
  }

  // [LAW:single-enforcer] The session's agent ended, so the session goes now
  // by the sweep's own retire, rather than at a sweep: a turn still drawing it
  // finishes first, and its release retires it. A request after this revives
  // it as a request revives any retired session.
  ended(session: SessionId): void {
    if (!this.lifetimes.has(session)) return;
    this.lifetimes.set(session, "ended");
    this.retireIdle(session);
  }

  currentSession(session: SessionId) {
    const record = this.records.get(session);
    if (record?.phase.kind !== "live") return undefined;
    return {
      context: record.phase.declared.get().context,
      worldState: this.documentOf(session),
    };
  }

  // [LAW:one-source-of-truth] Every session the collector reads has its
  // request at the keys of its latest stamp. Restarting reads that pair
  // without reactivating a session or handing the renderer its environment.
  liveSessions(): ReadonlyArray<{ context: Context; worldState: WorldState }> {
    return [...this.records.keys()].flatMap(
      (session) => this.currentSession(session) ?? [],
    );
  }

  // One sweep. Public so a test can run it at an instant it chose.
  // A read session also waits out every turn still drawing it; one nothing
  // reads is retired as it is.
  sweep(): void {
    for (const [session, lifetime] of [...this.lifetimes]) {
      if (lifetime === "named") this.lifetimes.set(session, "idle");
      else if (!this.deps.watched(session)) this.retireIdle(session);
    }
  }

  // A session nothing reads is retired as it is; a read one once no turn
  // draws it.
  private retireIdle(session: SessionId): void {
    const record = this.records.get(session);
    if (record?.phase.kind !== "live") this.retired(session, () => {});
    else if (record.turns === 0) this.retire(record, record.phase);
  }

  stats(): CollectorStats {
    const all = [...this.records.values()];
    return {
      sessions: all.length,
      retiring: all.filter((r) => r.phase.kind === "retiring").length,
    };
  }

  // Every session's references close with the daemon.
  close(): void {
    this.disarmSweep();
    for (const { phase } of this.records.values())
      if (phase.kind === "live") release(phase);
    runInAction(() => this.records.clear());
    this.polls.clear();
    this.lifetimes.clear();
  }

  private open(
    session: SessionId,
    request: CollectedRequest<Context>,
  ): SessionRecord<Context> {
    const subscriptions: Subscribed = {
      plugins: new Map(),
      runs: new Map(),
      env: [],
      unknown: [],
    };
    const reader = this.reader({ session, request, subscriptions });
    const first = reader.inputs.get();
    // [LAW:no-silent-failure] A session's first stamp has no document to keep:
    // one that fails fails the request that named it, and takes nothing.
    let document: WorldState;
    try {
      if (first.owners.kind === "failed") throw new Error(first.owners.reason);
      document = assembleFacts(
        undefined,
        session,
        first.owners.value,
        first.daemon,
        instantAt(this.deps.clock),
        first.displays,
      );
    } catch (e) {
      reader.references.close();
      throw e;
    }
    const stamped: Stamped = observable(
      { document, from: first, owed: new Map<RendererName, DeliveryTicket>() },
      { document: observableRef, from: false, owed: false },
    );
    return observable(
      {
        session,
        stamped,
        subscriptions,
        turns: 0,
        phase: this.watch(session, stamped, reader),
      },
      {
        session: false,
        stamped: false,
        subscriptions: observableRef,
        turns: false,
        phase: observableRef,
      },
    );
  }

  // A retiring record read again: references at the request's keys, and its stamps
  // go on from the document it kept.
  private live(
    record: SessionRecord<Context>,
    request: CollectedRequest<Context>,
  ): Live<Context> {
    return this.watch(
      record.session,
      record.stamped,
      this.reader({ ...record, request }),
    );
  }

  private reader(keys: DeclaredFor<Context>): Reader<Context> {
    const references = new References();
    const declared = observable.box(this.declared(keys, references), {
      deep: false,
    });
    const owners = computed(() => this.read(declared.get()));
    return {
      references,
      declared,
      inputs: computed(() => ({
        owners: owners.get(),
        daemon: this.daemon.get(),
        displays: this.deps.displays(keys.request.context.sighting),
      })),
    };
  }

  // [LAW:no-ambient-temporal-coupling] The stamp of every owner landing is
  // taken in a reaction's effect, not a derivation: a stamp is the instant of
  // its turn, and a computed that read the clock and its own prior answer
  // would answer by when it ran.
  private watch(
    session: SessionId,
    stamped: Stamped,
    reader: Reader<Context>,
  ): Live<Context> {
    const stop = reaction(
      () => reader.inputs.get(),
      (moved) =>
        runInAction(() => {
          // The read a request's stamp already took.
          if (moved === stamped.from) return;
          const changed = this.stamp({ session, stamped }, moved);
          if (!changed) return;
          // [LAW:single-enforcer] The destination is decided once, here, and the
          // delivery carries it. A waiting delivery for the same renderer reads the
          // document at its slot, so it covers this stamp; one waiting for another
          // renderer does not, so a fresh one queues beside it. Every renderer's
          // waiting delivery is kept, so a destination that flips back to a renderer
          // whose delivery still waits queues nothing.
          const to = this.deps.destination(session);
          if (stamped.owed.has(to)) return;
          const ticket: DeliveryTicket = {};
          stamped.owed.set(to, ticket);
          // [LAW:no-ambient-temporal-coupling] The mark clears inside the read,
          // before the document is taken: a stamp that lands after the read
          // finds no delivery owed and queues a fresh one, so none is lost.
          // Only this delivery's own mark clears: a stale delivery for the same
          // renderer may read late while a fresh one waits.
          this.deps.clock.detach(`world state delivery ${session}`, () =>
            this.deps.deliver({
              kind: "world-state",
              session,
              to,
              document: () => {
                if (stamped.owed.get(to) === ticket) stamped.owed.delete(to);
                return this.documentOf(session);
              },
            }),
          );
        }),
      {
        // The expression cannot throw; the effect's catch is `stamp`.
        onError: (e) =>
          this.deps.log(
            "error",
            `world state stamp threw sid=${JSON.stringify(session)}: ${inspect(e)}`,
          ),
      },
    );
    return { kind: "live", ...reader, stop };
  }

  // [LAW:single-enforcer] The one taker of a session's references: every keyed
  // entry at its locator's keys and each subscribed plugin source, taken in
  // one body, so the entry a moved key names is referenced before the one it left
  // is released (`References.declare`).
  // [LAW:no-silent-failure] A declaration that throws keeps the references it had,
  // and its lanes answer its failure, naming the cause, which is logged here.
  private declared(
    { session, request, subscriptions }: DeclaredFor<Context>,
    references: References,
  ): Declared<Context> {
    const sid = JSON.stringify(session);
    const poll = this.polls.get(session);
    try {
      const {
        result: { lanes, faults },
        acquired,
        released,
      } = references.declare(() =>
        declareLanes(
          this.deps.owners,
          references,
          locatorOf(request),
          subscriptions,
          poll
            ? references.deferNew(() => {
                poll.deferred = true;
              })
            : references,
        ),
      );
      for (const fault of faults)
        this.deps.log("error", `session declaration threw sid=${sid} ${fault}`);
      // [LAW:verifiable-goals] A declaration that moved a reference — a request
      // naming another key, a subscription moving — says so; one that kept
      // what the session referenced writes nothing.
      if (acquired + released > 0)
        this.deps.log(
          "info",
          `session declared sid=${sid} acquired=${acquired} released=${released} references=${references.size}`,
        );
      return { ...request, lanes };
    } catch (e) {
      this.deps.log(
        "error",
        `session declaration threw sid=${sid}: ${inspect(e)}`,
      );
      return {
        ...request,
        lanes: settledLanes(
          failed(`session declaration threw: ${String(e)}`, "read"),
          subscriptions,
        ),
      };
    }
  }

  private inputsOf(locator: Locator) {
    return { ...locator, deps: this.deps.owners };
  }

  private read(declared: Declared<Context>): Ok<Readings> | Failed {
    try {
      return ok(readingsOf(this.inputsOf(locatorOf(declared)), declared.lanes));
    } catch (e) {
      return failed(`reading the owners: ${String(e)}`, "read");
    }
  }

  // [LAW:single-enforcer] The one stamp of a session's document, against the
  // one it replaces: the document itself when nothing it holds moved, and a
  // failed stamp keeps the prior readings and says why (`failedStamp`).
  // Answers whether the document moved.
  private stamp(
    { session, stamped }: Pick<SessionRecord<Context>, "session" | "stamped">,
    moved: StampInputs,
  ): boolean {
    const prior = stamped.document;
    const { owners, daemon } = moved;
    const next =
      owners.kind === "failed"
        ? failedStamp(prior, owners.reason, daemon, moved.displays)
        : this.assembled(
            prior,
            owners.value,
            daemon,
            instantAt(this.deps.clock),
            moved.displays,
          );
    const failure = next === prior ? null : next.stampFailure;
    // [LAW:no-silent-failure] Told to the log as well as to the bar.
    if (failure !== null)
      this.deps.log(
        "error",
        `world state sid=${JSON.stringify(session)}: ${failure}`,
      );
    stamped.document = next;
    stamped.from = moved;
    return next !== prior;
  }

  private assembled(
    prior: WorldState,
    readings: Readings,
    daemon: DaemonFacts,
    at: Instant,
    displays: DisplayFacts,
  ): WorldState {
    try {
      return assembleFacts(
        prior,
        prior.session,
        readings,
        daemon,
        at,
        displays,
      );
    } catch (e) {
      return failedStamp(
        prior,
        `stamping the world state: ${String(e)}`,
        daemon,
        displays,
      );
    }
  }

  // [LAW:no-ambient-temporal-coupling] A retired session references nothing at
  // once, and its record stays `retiring` until the retire settles: an output
  // taken meanwhile may still name it. A settled retire, answered or threw,
  // leaves the renderer holding none of the session's document
  // (src/renderer-interface/interface.ts), so the record goes either way. It goes only
  // from the retiring period this retire began: a record a request revived,
  // or one retired again since, is not this retire's to remove.
  private retire(record: SessionRecord<Context>, live: Live<Context>): void {
    this.polls.delete(record.session);
    release(live);
    const retiring = { kind: "retiring" } as const;
    runInAction(() => (record.phase = retiring));
    // [LAW:no-ambient-temporal-coupling] The record leaves however the
    // retire ended: one that threw reaches the clock, and keeping the record
    // would only reference a session nothing will retire again.
    this.retired(record.session, () => {
      if (
        record.phase === retiring &&
        this.records.get(record.session) === record
      )
        runInAction(() => this.records.delete(record.session));
    });
  }

  // [LAW:single-enforcer] Every retire the sweep makes: said, handed to every
  // renderer that holds the session, and `ended` however that went.
  private retired(session: SessionId, ended: () => void): void {
    this.lifetimes.delete(session);
    this.deps.log("info", `session retired sid=${JSON.stringify(session)}`);
    this.deps.clock.detach(`session retire ${session}`, async () => {
      try {
        await this.deps.deliver({ kind: "retire", session });
      } finally {
        ended();
        if (this.lifetimes.size === 0) this.disarmSweep();
      }
    });
  }

  // A request, a click or a hand-off named the session.
  private named(session: SessionId): void {
    this.lifetimes.set(session, "named");
  }

  private armSweep(): void {
    if (this.stopSweep !== null) return;
    this.stopSweep = this.deps.clock.every(
      "session sweep",
      SESSION_SWEEP_MS,
      () => this.sweep(),
      { unref: true },
    );
  }

  private disarmSweep(): void {
    this.stopSweep?.();
    this.stopSweep = null;
  }
}
