// The host's one path to a renderer: every input it hands one passes the
// renderer's mailbox, and is one turn, which answers with the turn's output or
// with how the turn failed: a turn's throw comes back as a value, never as a
// rejection. Subscription changes are taken here, in the order the turns
// answered, its config changes landed, and its acts performed once they have;
// a present a turn that answers no request returned is refused. A caller whose
// own event records the turn takes it by `answer`; every other input is taken
// by `deliver`, which writes the turn's own line.
//
// [LAW:no-ambient-temporal-coupling] The mailbox is the one owner of a
// renderer's turns: it sends the renderer its next input only once the last
// has answered, in the order the inputs arrived, so no two turns of one
// renderer are ever in flight and a turn never waits for another. An input
// is made as its slot comes up, so what it reads of the host (whether a
// click's client left, the clock's two readings it carries) is read after
// every turn ahead of it. A turn's changes land in its own slot, and so do their
// `effect-done` turns, so the next input finds them landed: the renderer
// never waits for a landing. Its acts go on after the slot, and each one's
// `effect-done` joins the mailbox when it ends.
//
// [LAW:one-source-of-truth] The origins a turn's output names are the ones
// config discovery follows. Each one the renderer was not yet served gets
// its `config` turn in the same slot, as does each one a turn's landing
// moved, ahead of the landing's `effect-done` turns, so the turn after finds
// the config it needs held, and a click's consequence reads the config its
// landing left.

import {
  holdingMoveOf,
  isCommand,
  sessionOfEvent,
  type Diagnostic,
  type ConfigChange,
  type Command,
  type CommandReply,
  type ReplyTo,
  type Effect,
  type EffectOutcome,
  type Event,
  type EventInput,
  type HoldingMove,
  type Notification,
  type RendererOutput,
  type TimedRenderer,
  type Timed,
  type TurnFailure,
  type TurnOutcome,
  type Subscriptions,
  type TurnRecord,
} from "../renderer-interface/interface.js";
import { eventLine } from "../utils/logfmt.js";
import type { Release } from "../utils/references.js";
import { readingsAt } from "../utils/instant.js";
import type { DaemonEvent } from "../utils/event-hold.js";
import type { StoreReport } from "./foundations/stored-file.js";
import type { StoreWrite } from "../renderer-interface/stored-state.js";
import { elapsedMs, spanMs, type Monotonic, type Timekeeper } from "../time.js";
import {
  stagerOver,
  UNTIMED,
  type Stager,
  type StagePrefix,
  type Stages,
} from "./foundations/stages.js";
import type { DaemonLogger, LogLevel } from "../utils/logger";
import {
  noFormFor,
  UNKNOWN_FIELDS,
  UNKNOWN_TAG,
} from "../renderer-interface/unknown";
import { KeyedSerialQueue, type Place } from "../utils/keyed-serial-queue.js";
import type { SessionId } from "./foundations/session-id.js";
import { LEVEL } from "./foundations/request-event.js";
import type { MailboxStats } from "./foundations/stats-snapshot.js";
import { CrossedFailure, type Failure } from "./foundations/verb-error.js";
import { failureOf } from "./foundations/host-failure.js";
import {
  performChanges,
  configEffectOutcome,
  type ApproveRepo,
  type ConfigLanding,
} from "./effect-interpreter.js";
import {
  heardOutput,
  type Heard,
  type HeardFrame,
  type HeardPresent,
} from "./heard-frames.js";
import type { RendererStores } from "./session-stores.js";
import {
  NO_FINISH,
  type RewriteRecovery,
  type WriteConfigFile,
} from "./file-rewrites.js";
import { outlives, type HostAct, type HostOutcome } from "./acts.js";
import type { RequestedRun, RunAct } from "./foundations/run-authorization.js";
import type { RunEvidence } from "../click/wire.js";
import type { Asked } from "../utils/outcome.js";
import {
  MailboxHistory,
  type InputKind,
  type PollTrace,
} from "./poll-misses.js";
import { isPollFact } from "../renderer-interface/poll-validity.js";
import { PollFrames, type PollFrame } from "./poll-frames.js";
import type { WorldState } from "../facts/world-state.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { RendererWake } from "./renderer-wake.js";
import { isEnvironmentOutput } from "./environment-output.js";
import { originKey, type RenderOrigin } from "../config-hint.js";
import type { ConfigSnapshot } from "../config/config-snapshot.js";
import type { RendererConfigs } from "./config-discovery/config-discovery.js";

import { ACTS_ON_DAEMON, type ActsOn } from "./foundations/protocol.js";
import type { RendererName } from "./foundations/renderer-name.js";

// A turn as the host took it: how it ended, how long it waited in the
// mailbox, how long the renderer's turn took and what the hop to it cost, null
// for a turn no renderer answered, and how each of its effects settled before
// it returned: its changes, and the acts over in the turn, in the order they
// were returned.
export type HostTurn = TakenTurn & {
  readonly settled: readonly HostOutcome[];
};
// [LAW:nothing-unseen] A click's turn, and where the time of its slot went:
// its event is the one that states it.
export type ClickTurn = HostTurn & { readonly stages: Stages };
// A frame's receipt, the `effect-done` its renderer is owed: `reason` is null
// for a frame a client took.
type Receipt = (
  effect: Pick<Effect, "id" | "session">,
  reason: string | null,
) => void;
// A statusline frame's receipt, which also answers the daemon events the
// frame showed once its client took it. A feed frame's are answered by the
// feeds, as each subscriber's write shows them.
type SettlePresentation = (
  present: Pick<HeardPresent, "id" | "session" | "displayedEvents">,
  reason: string | null,
) => void;
type TakenTurn = Heard<TurnOutcome> & {
  readonly settlePresentation: SettlePresentation;
  readonly queuedMs: number;
  readonly turnMs: number | null;
  readonly hopMs: number | null;
  // Failure preparing the origin this context will draw from.
  readonly configFailure?: Failure;
};

// [LAW:nothing-unseen] Give every secondary renderer failure its own field
// in the diagnostic for the input that encountered it.
const finalizationFields = (
  outcome: { readonly kind: "answered" } | TurnFailure,
): Array<TurnRecord[number]> =>
  (outcome.kind === "threw" ? (outcome.secondary ?? []) : []).map(
    ({ stage, failure }) => [
      `finalize.${stage}`,
      `${failure.kind}: ${failure.detail}`,
    ],
  );

// What a caller makes as its input's slot comes up: the event, or why there
// is none to send, which is the turn's failure. The host stamps it with the
// slot's readings.
type StartEvent = Extract<Event, { kind: "start" }>;
type StartRequest = Omit<StartEvent, "configs">;
type BeforeDiscovery = Exclude<Notification, StartEvent> | StartRequest;

interface MadeEvent<E = Event> {
  readonly kind: "event";
  readonly event: E;
  // [LAW:locality-or-seam] Host-only data. Stamping sends the event alone.
  readonly runEvidence?: readonly RunEvidence[];
}
export type Made<E = BeforeDiscovery> = MadeEvent<E> | Failure;
type MadeClick = Made<Extract<Notification, { kind: "click" }>>;

// [LAW:locality-or-seam] The renderer's stores as its mailbox moves them
// (src/daemon/session-stores.ts): each input's move is made in the ledger as
// it is stamped, and a hand-off whose input was never answered is let go of.
export interface SlotStores {
  prepareSettings: RendererStores["prepareSettings"];
  take(writes: readonly StoreWrite[]): void;
  moved(move: HoldingMove): Pick<EventInput, "released" | "handed">;
  released(session: SessionId): void;
}

// What the host's turns act in: the performer of acts, the trust book's
// directory, what config discovery found at each origin it follows, whether
// the daemon's close has begun, and where an act's failure goes that no
// session's bar can hold.
export interface HostWorld {
  // The home a rebased landing's chain is loaded against, as its click's own
  // proof loaded it.
  readonly home: string;
  readonly turnTrace?: TurnTrace;
  readonly authorizeRun: (
    request: RequestedRun,
    captures: readonly RunEvidence[],
  ) => Asked<RunAct>;
  readonly perform: (act: HostAct, actsOn: ActsOn) => Promise<HostOutcome>;
  readonly stateDir: string;
  readonly configs: RendererConfigs;
  readonly writeConfigFile: WriteConfigFile;
  // [LAW:one-source-of-truth] One recovery for every renderer: a restoration
  // one host failed is one any host's next click retries. The host's turns
  // retry, guard and keep; reading its journal is whoever starts the host's.
  readonly recovery: Pick<RewriteRecovery, "holds" | "recover" | "remember">;
  readonly closing: () => boolean;
  readonly acknowledgeDisplayed: (events: readonly DaemonEvent[]) => void;
  // What a store found of its file, said as every store's is.
  readonly reported: (reports: readonly StoreReport[]) => void;
  readonly unheard: (text: string, fromEnvironment?: true) => void;
  // A line this daemon cannot tell the severity of, shown ❓ on every bar,
  // one message per subject.
  readonly unclassified: (about: string, text: string) => void;
}

export interface RendererHost {
  forgetPolls(session: SessionId | null): void;
  reuse(
    req: CheckedRenderRequest,
    world: WorldState,
    poll?: PollTrace,
  ): (PollFrame & { taken(): void }) | undefined;
  readonly name: RendererName;
  // [LAW:no-ambient-temporal-coupling] Begin or end a recording between
  // complete turns. Replacing the worker here cannot interrupt a draw.
  recordingBoundary<T>(operation: () => Promise<T>): Promise<T>;
  // One turn, recorded by the caller: a request's answer writes both its
  // turns on the request's render event. `make` is called as the input's
  // slot comes up, and answers the input, or why there is none to send,
  // which is the turn's failure.
  answer<K extends BeforeDiscovery["kind"]>(
    kind: K,
    make: () => Made<Extract<BeforeDiscovery, { kind: K }>>,
    poll?: PollTrace,
  ): Promise<HostTurn>;
  // A click keeps its session busy until its mailbox slot lands. `actsOn` is
  // where its acts go: asked of every click, never assumed.
  answerClick(
    session: SessionId | null,
    actsOn: ActsOn,
    make: () => MadeClick,
  ): Promise<ClickTurn>;
  // One turn no one waits on the answer of, recorded on its own line, its
  // fault said on every bar. `about` is what the host knows of the input
  // beyond its session, for that line.
  deliver<K extends BeforeDiscovery["kind"]>(
    kind: K,
    make: () => Made<Extract<BeforeDiscovery, { kind: K }>>,
    about: TurnRecord,
  ): Promise<Delivered>;
  // A fresh renderer's start, recorded on its own line: it heads the
  // mailbox, behind only the slot in progress, since every input after it is
  // about the sessions it hands in.
  start(
    make: () => Made<StartRequest>,
    about: TurnRecord,
  ): Promise<TurnOutcome>;
  // An inspection or teardown event, answered by its own reply. One whose
  // asker stopped waiting (`until` aborted) before its slot is not made, and
  // rejects with the signal's reason.
  command<C extends Command>(
    event: C,
    until?: AbortSignal,
  ): Promise<ReplyTo<C["kind"]>>;
  // What discovery found at each of `origins` moved: each gets its `config`
  // turn, made from what discovery holds as its slot comes up.
  moved(origins: readonly RenderOrigin[]): void;
  // [LAW:no-ambient-temporal-coupling] The wake's end, first in the
  // daemon's teardown: no `due` is made after it.
  closeWake(): void;
  // [LAW:nothing-unseen] The input in the renderer's turn now, and how many
  // wait behind it.
  stats(): MailboxStats;
  // What an answer taken outside the mailbox wrote (an in-process
  // renderer's teardown), written as its turns' lines are.
  wrote(diagnostics: readonly Diagnostic[]): void;
}

// What this daemon reads of a line a renderer wrote: the level it logs it
// at, and what it has no form for in the line, or null when it read it whole.
const heardLine = (
  diagnostic: Diagnostic,
): { readonly level: LogLevel; readonly unread: string | null } => {
  if (diagnostic.level === UNKNOWN_TAG)
    return {
      level: "warn",
      unread: noFormFor("daemon", "level", diagnostic.named),
    };
  const fields = diagnostic[UNKNOWN_FIELDS];
  return {
    level: diagnostic.level,
    unread:
      fields === undefined
        ? null
        : fields
            .map((field) => noFormFor("daemon", "diagnostic field", field))
            .join(", "),
  };
};

// [LAW:types-are-the-program] A turn's failure as the outcome of what waited
// on it: a bad request is refused, a close is a close, anything else failed.
const THREW_AS = {
  "bad-request": "refused",
  threw: "failed",
  closing: "closing",
  abandoned: "failed",
  down: "failed",
} as const satisfies Record<
  Failure["kind"],
  Exclude<EffectOutcome["kind"], "ok" | "skipped">
>;

// [LAW:types-are-the-program] Whether a renderer of this build shows a
// refusal or failure of an effect of each kind on the bar of the session it
// names: an act's and a change's it does; a present's it only settles; and an
// effect this build has no form for is one whose showing it cannot know. A
// new kind fails to compile here until it says which.
const SHOWN_BY_ITS_RENDERER = {
  present: false,
  change: true,
  "settings-commit": true,
  "approve-repo": true,
  copy: true,
  open: true,
  run: true,
  "type-slash": true,
  "launch-agent": true,
  [UNKNOWN_TAG]: false,
} as const satisfies Record<Effect["kind"], boolean>;

// What became of an input whose fault the host said itself: answered,
// unheard because its renderer was down, or unanswered.
export interface Delivered {
  readonly kind: "answered" | "down" | "unanswered";
}
const deliveredOf = (turn: TurnOutcome): Delivered => ({
  kind:
    turn.kind === "answered"
      ? "answered"
      : turn.failure.kind === "down"
        ? "down"
        : "unanswered",
});

// A turn as its slot leaves it: what the renderer answered, and its effects'
// outcomes, which settle once its acts have, after the slot.
// [LAW:types-are-the-program] Only a turn that threw can go unreceived, so
// an unreceived turn always carries its failure.
type Slotted = {
  readonly settled: Promise<readonly HostOutcome[]>;
} & (
  | { readonly received: true; readonly turn: TakenTurn }
  | {
      readonly received: false;
      readonly turn: Extract<TakenTurn, { kind: "threw" }>;
    }
);

// [LAW:types-are-the-program] Delivery of an origin the generation follows:
// scheduled, its delivery failed, or received. An origin the generation does
// not follow has no delivery, so the held kinds exclude it.
type Delivery =
  | { readonly kind: "scheduled" | "unreceived" }
  // The immutable observation actually offered to this worker. Discovery
  // may publish a newer observation before the worker selects this one.
  | { readonly kind: "received"; readonly config: ConfigSnapshot };
type ConfigDelivery = Delivery | { readonly kind: "unfollowed" };
const UNFOLLOWED: ConfigDelivery = { kind: "unfollowed" };

// A part of the generation's declaration as the host adopted it. A
// generation's renderer has declared nothing until its first output is
// taken, so its first declaration of each part is taken whole.
type Declared =
  | { readonly kind: "undeclared" }
  | { readonly kind: "declared"; readonly value: Subscriptions };
const UNDECLARED = { kind: "undeclared" } as const;
// The fields each part is made of. Demand is every field the other parts do
// not hold: a field added to the declaration fails to compile until it is
// placed.
type Field = keyof Subscriptions;
const ORIGINS = ["configs"] as const satisfies readonly Field[];
const SELECTIONS = ["configSelections"] as const satisfies readonly Field[];
const DEMAND = ["sources", "managedFolders", "lanes"] as const;
const DEMAND_IS_THE_REST: Exclude<
  Field,
  (typeof ORIGINS | typeof SELECTIONS | typeof DEMAND)[number]
> extends never
  ? true
  : never = true;
void DEMAND_IS_THE_REST;
// [LAW:one-source-of-truth] The renderer's pipe holds one declaration and
// hands back the field it already held when a line declares it again
// (src/renderer-interface/wire.ts), so a field that did not move is the same
// value.
const moves = (
  held: Declared,
  next: Subscriptions,
  part: readonly Field[],
): boolean =>
  held.kind === "undeclared" ||
  part.some((field) => held.value[field] !== next[field]);

type ConfigFollowing =
  | { readonly kind: "following"; readonly named: readonly RenderOrigin[] }
  | { readonly kind: "failed"; readonly failure: Failure };

// Why an origin's `config` turn ran in the slot of the turn that named or
// moved it, and the name its stages go under on that turn's event.
const CONFIG_WHY = {
  "config-subscribed": "subscribed",
  "config-landed": "config",
} as const satisfies Record<string, StagePrefix>;
type ConfigWhy = keyof typeof CONFIG_WHY;

type ConfigTurn = {
  readonly settled: Promise<readonly HostOutcome[]>;
} & (
  | { readonly kind: "received"; readonly failure: Failure | null }
  | { readonly kind: "unreceived"; readonly failure: Failure }
);

// Node's process entry supplies its diagnostic channel. Embedded hosts can
// observe the same turns without loading a process-specific module.
export interface TurnTrace {
  readonly hasSubscribers: boolean;
  publish(
    detail: Pick<HostTurn, "queuedMs" | "turnMs" | "hopMs"> & {
      readonly renderer: RendererName;
      readonly kind: Event["kind"];
      readonly frames: number;
    },
  ): void;
}

export function rendererHost(
  name: RendererName,
  // The clock every input's readings are made on, a hop is timed on, and the
  // renderer's wake is armed on.
  clock: Pick<Timekeeper, "now" | "monotonic" | "after" | "detach" | "failed">,
  renderer: TimedRenderer,
  log: DaemonLogger,
  collector: {
    // [LAW:single-enforcer] Where changed subscriptions go: the
    // collector, which diffs each whole set against the last.
    readonly subscribed: (subscriptions: Subscriptions) => void;
    // Where the frames an output's feeds drew go: the host's feeds, which
    // send each subscriber what changed for it.
    readonly frames: (
      frames: readonly HeardFrame[],
      settled: (frame: HeardFrame, delivered: boolean) => void,
    ) => void;
    // [LAW:single-enforcer] The renderer's stores: where every output's
    // stored writes go, before any later input, and which sessions the
    // renderer holds, moved only as an input is made in its slot.
    readonly stores: SlotStores;
    // [LAW:single-enforcer] [LAW:no-ambient-temporal-coupling] Every turn
    // holds the session its event names until it settles, so no sweep retires
    // a session under a turn on it.
    readonly referenceSession: (session: SessionId) => () => void;
    // [LAW:single-enforcer] Where every turn's record goes as the renderer
    // answered it, whatever input the turn took.
    readonly recorded: (record: TurnRecord) => void;
  },
  world: HostWorld,
): RendererHost {
  const mailbox = new KeyedSerialQueue<RendererName>(
    clock.detach,
    (name) => `renderer ${name} mailbox`,
  );
  let generation = 0;
  const stamped = stampedOf(clock, collector.stores);
  // [LAW:nothing-unseen] The input whose slot holds the mailbox, and since
  // when: its answer, its changes landing and their `effect-done` turns.
  let holder: { input: string; readonly since: Monotonic } | null = null;
  const history = new MailboxHistory(name);
  const polls = new PollFrames();
  // [LAW:one-source-of-truth] A due observes the sessions of admitted clicks
  // whose slots have yet to land. Outliving effects do not keep a menu busy.
  const pendingClicks = new Map<SessionId, { count: number }>();
  const pendingClick =
    (session: SessionId): (() => Release) =>
    () => {
      const held = pendingClicks.get(session) ?? { count: 0 };
      held.count++;
      pendingClicks.set(session, held);
      return () => {
        if (--held.count === 0) pendingClicks.delete(session);
      };
    };
  // [LAW:one-source-of-truth] Delivery for the origins in the renderer's
  // latest subscriptions. Reserve a batch before entering its config turns,
  // which can publish subscriptions of their own. A start clears delivery.
  let configs = new Map<string, Delivery>();
  // [LAW:one-source-of-truth] An origin the latest declaration does not name
  // is unfollowed: it is the one delivery no entry holds.
  const deliveryOf = (key: string): ConfigDelivery =>
    configs.get(key) ?? UNFOLLOWED;
  // A declaration can name origins that discovery failed to acquire. Keep
  // the last applied holds so an unsuccessful START can restore them.
  let followedOrigins: Subscriptions["configs"] = [];
  // [LAW:one-source-of-truth] The generation's declaration, each part as the
  // host adopted it: its origins once their delivery is planned, its
  // selections once resolved, its demand once published. Discovery follows
  // apart from it, so the origins it holds are not the ones followed.
  let origins: Declared = UNDECLARED;
  let selected: Declared = UNDECLARED;
  let demand: Declared = UNDECLARED;
  let followFailure: Failure | null = null;
  // [LAW:no-ambient-temporal-coupling] Only a complete replacement can
  // publish over the predecessor's declaration. Later inputs stay out of a
  // generation whose initial turn never reached that point.
  let startFailure: Failure | null = null;

  type StartResult =
    | { readonly kind: "threw"; readonly failure: Failure }
    | { readonly kind: "answered"; readonly event: StartEvent };

  const endedStart = (result: StartResult): void => {
    startFailure = result.kind === "threw" ? result.failure : null;
    if (result.kind === "threw") return;
    configs.clear();
    for (const { origin, config } of result.event.configs)
      configs.set(originKey(origin), { kind: "received", config });
    origins = UNDECLARED;
    selected = UNDECLARED;
    demand = UNDECLARED;
    followFailure = null;
  };

  const follow = (wanted: Subscriptions["configs"]): void => {
    world.configs.follow(wanted);
    followedOrigins = wanted;
  };

  // [LAW:one-source-of-truth] Restoring a generation uses the same discovery
  // holds as an ordinary config turn. It still follows preceding origins
  // until the replacement answers with its own complete declaration.
  const prepareStart = (
    event: Omit<StartEvent, "configs">,
    borrow: (wanted: Subscriptions["configs"]) => void,
  ): StartEvent => {
    const wanted = new Map(followedOrigins.map((o) => [originKey(o), o]));
    for (const origin of origins.kind === "declared"
      ? origins.value.configs
      : [])
      wanted.set(originKey(origin), origin);
    for (const { context } of event.sessions)
      wanted.set(originKey(context.requested), context.requested);
    if (wanted.size > followedOrigins.length || followFailure !== null)
      borrow([...wanted.values()]);
    const configs = [...wanted].map(([key, origin]) => {
      const config = world.configs.snapshotOf(origin);
      if (config === null)
        throw new Error(`no config snapshot for renderer start origin ${key}`);
      const retained = world.configs.retainedOf(origin);
      return {
        origin,
        config,
        ...(retained === undefined ? {} : { retained }),
      };
    });
    return { ...event, configs };
  };

  // [LAW:single-enforcer] The one way into the renderer's turn: `slot` once
  // every slot asked for before it has ended, handed how long it waited and
  // a way to name the input holding it.
  const inMailbox = <T>(
    kind: InputKind,
    slot: (queuedMs: number, holds: (input: string) => void, since: Monotonic) => Promise<T>,
    at: Place = "last",
  ): Promise<T> => {
    const asked = clock.monotonic();
    const dequeue = history.enqueue(kind);
    return mailbox.run(
      name,
      async () => {
        dequeue();
        const queuedMs = elapsedMs(clock, asked);
        const held = { input: "-", since: clock.monotonic() };
        holder = held;
        try {
          return await slot(queuedMs, (input) => void (held.input = input), held.since);
        } finally {
          holder = null;
        }
      },
      at,
    );
  };

  // A turn no renderer answered: nothing of it was taken, so the
  // subscriptions last taken stand.
  const unanswered = (failure: Failure, queuedMs: number): Slotted => ({
    received: false,
    turn: {
      kind: "threw",
      failure,
      record: [],
      effects: [],
      settlePresentation: settling(receiptFor(generation)),
      queuedMs,
      turnMs: null,
      hopMs: null,
    },
    settled: Promise.resolve([]),
  });

  const commandLabel = (event: Command): string =>
    `renderer ${name} command ${event.kind}`;

  // [LAW:parse-dont-validate] Check correlation before the host can accept
  // a successful command's stores or declarations. [LAW:single-enforcer] The
  // reply's shape is the wire's parse's: this checks only that it answers
  // the command asked.
  const requireReply = (
    event: Command,
    reply: CommandReply | undefined,
  ): void => {
    const label = commandLabel(event);
    if (reply == null) throw new Error(`${label} returned no reply`);
    if (reply.kind !== event.kind)
      throw new Error(`${label} returned a ${reply.kind} reply`);
    if (
      event.kind === "debug" &&
      reply.kind === "debug" &&
      reply.snapshot.what !== event.what
    )
      throw new Error(`${label} returned no ${event.what} snapshot`);
  };

  // [LAW:single-enforcer] The transport owns whether the renderer
  // answered. Host failures during landing cannot replace that answer.
  const inSlot = async (
    input: EventInput,
    queuedMs: number,
    actsOn: ActsOn,
    stages: Stager,
    captures: readonly RunEvidence[] = [],
  ): Promise<Slotted> => {
    if (input.event.kind === "start") generation++;
    const receipt = receiptFor(generation);
    const session = sessionOfEvent(input.event);
    let release = (): void => {};
    let answered: Timed<RendererOutput>;
    let span: ReturnType<MailboxHistory["begin"]> | undefined;
    let landedFrom: Monotonic | null = null;
    try {
      let sentAt: Monotonic;
      try {
        if (session !== null) release = collector.referenceSession(session);
        polls.sending(input, session);
        sentAt = clock.monotonic();
        span = history.begin(input.event.kind, session, queuedMs, sentAt);
        answered = await renderer.answer(input);
      } catch (thrown) {
        polls.forget(null);
        recordTaken("session release", release);
        // [LAW:one-source-of-truth] No renderer answered, so none is counted
        // as holding what this input handed.
        for (const { session: handed } of input.handed)
          recordTaken("undo hand-off", () => collector.stores.released(handed));
        const failure = failureOf(thrown);
        if (input.event.kind === "start")
          endedStart({ kind: "threw", failure });
        return unanswered(failure, queuedMs);
      }
      // [LAW:parse-dont-validate] Every transport's answer arrives here, so
      // here its frames are read: past this line each holds its events as a list.
      landedFrom = recordTaken("renderer round-trip timing", () =>
        clock.monotonic(),
      );
      let output = heardOutput(answered);
      polls.answered(input, output);
      recordDiagnostics(output.diagnostics);
      if (isCommand(input.event)) {
        if (output.kind === "answered") requireReply(input.event, output.reply);
        if (output.frames.length > 0 || output.effects.length > 0) {
          // [LAW:effects-at-boundaries] Commands can finalize stores and
          // declarations. Their replies cannot publish a frame or act.
          const problem = `${commandLabel(input.event)} returned a frame or effect`;
          if (output.kind === "answered") throw new Error(problem);
          recordDiagnostics([{ level: "error", line: problem }]);
          output = { ...output, frames: [], effects: [] };
        }
      } else if (output.kind === "answered" && output.reply !== undefined) {
        recordDiagnostics([
          {
            level: "error",
            line: `renderer ${name} returned an unasked command reply to ${input.event.kind}`,
          },
        ]);
      }
      if (input.event.kind === "config" && startFailure === null) {
        const key = originKey(input.event.origin);
        if (deliveryOf(key).kind !== "unfollowed")
          configs.set(key, { kind: "received", config: input.event.config });
      }
      const {
        subscriptions,
        wake,
        frames,
        stored,
        diagnostics: _diagnostics,
        turnMs,
        ...answer
      } = output;
      const finalization = finalizationFields(answer);
      const turn: TakenTurn = {
        ...answer,
        // The renderer's own record leads: a render's line opens with its
        // session, as every reader of the log finds it.
        record: [...answer.record, ...finalization, ...movedFacts(input)],
        settlePresentation: settling(receipt),
        queuedMs,
        turnMs,
        // [LAW:no-silent-failure] A clock that cannot be read leaves the hop
        // untimed and the turn, which the renderer answered, goes on.
        hopMs:
          turnMs === null || landedFrom === null
            ? null
            : spanMs(sentAt, landedFrom) - turnMs,
      };
      span.turnMs = turnMs;
      span.hopMs = turn.hopMs;
      // [LAW:nothing-unseen] The turn's own time first, then the landing's.
      stages.add("turn", turn.turnMs);
      stages.add("hop", turn.hopMs);
      // [LAW:one-source-of-truth] Profilers use the transport's own timing and
      // mailbox wait. The values describe the entire turn, including its feeds.
      if (world.turnTrace?.hasSubscribers)
        world.turnTrace.publish({
          renderer: name,
          kind: input.event.kind,
          frames: frames.length,
          queuedMs,
          turnMs,
          hopMs: turn.hopMs,
        });
      if (input.event.kind === "start")
        endedStart(
          turn.kind === "threw"
            ? turn
            : { kind: "answered", event: input.event },
        );
      recordTaken("turn record", () => collector.recorded(turn.record));
      const { settled, configFailure } = await landInSlot(
        input.event,
        output,
        captures,
        receipt,
        actsOn,
        stages,
      );
      return {
        received: true,
        turn: {
          ...turn,
          ...(configFailure === null ? {} : { configFailure }),
        },
        settled: settled.finally(
          () => void recordTaken("session release", release),
        ),
      };
    } finally {
      // [LAW:no-silent-failure] Even if timing fails, pop the holder and
      // keep the answer that already landed.
      if (span)
        history.end(
          recordTaken("renderer landing timing", () => clock.monotonic()),
          landedFrom,
        );
    }
  };

  // [LAW:types-are-the-program] What each way a landing ends means for the
  // turn: the files discovery observes, and what becomes of its acts. One arm
  // per kind, so a new kind fails to compile. A landing that is not ok
  // performs none of the turn's acts.
  const landingFor = (
    landed: ConfigLanding,
    actsOn: ActsOn,
  ): {
    readonly files: readonly string[];
    readonly perform: (act: HostAct) => Promise<HostOutcome>;
  } => {
    const skipped = (reason: string) => async (): Promise<HostOutcome> => ({
      kind: "skipped",
      reason: `not performed: ${reason}`,
    });
    switch (landed.kind) {
      case "ok":
        return {
          files: landed.files,
          perform: (act) => world.perform(act, actsOn),
        };
      case "incomplete":
        return { files: landed.files, perform: skipped(landed.reason) };
      case "refused":
      case "failed":
        return { files: [], perform: skipped(landed.reason) };
      case "closing":
        return { files: [], perform: async () => landed };
    }
  };

  // [LAW:single-enforcer] After an answer, the host lands the configuration
  // batch, publishes the output, and settles every effect.
  const landInSlot = async (
    event: Event,
    output: Heard<RendererOutput>,
    captures: readonly RunEvidence[],
    receipt: Receipt,
    actsOn: ActsOn,
    stages: Stager,
  ): Promise<{
    readonly settled: Promise<readonly HostOutcome[]>;
    readonly configFailure: Failure | null;
  }> => {
    const changes = output.effects.filter(
      (effect): effect is ConfigChange => effect.kind === "change",
    );
    const answers = output.effects.filter(
      (effect): effect is ApproveRepo => effect.kind === "approve-repo",
    );
    const commits = output.effects.filter((e) => e.kind === "settings-commit");
    let sessionConfig: { text: string | null } | undefined;
    const landed = stages.time("land", (): ConfigLanding => {
      const [commit, ...others] = commits;
      if (commit === undefined) return landConfig(changes, answers, NO_FINISH);
      // [LAW:single-enforcer] A settings commit is its click's session's, one
      // per turn: each way a turn breaks that is refused by its own reason.
      if (others.length > 0)
        return { kind: "refused", reason: "a turn makes one settings commit" };
      if (event.kind !== "click")
        return {
          kind: "refused",
          reason: `a settings commit belongs to a click, not a ${event.kind} turn`,
        };
      if (event.click.session !== commit.session)
        return {
          kind: "refused",
          reason: "a settings commit belongs to its click's session",
        };
      try {
        const prepared = collector.stores.prepareSettings(
          commit.session,
          commit.picks,
        );
        return landConfig([...changes, ...commit.layers], answers, () => {
          sessionConfig = { text: prepared() };
        });
      } catch (error) {
        return { kind: "refused", reason: failureOf(error).message };
      }
    });
    if (landed.kind === "ok")
      recordTaken("landed config report", () => world.reported(landed.reports));
    const configOutcome = configEffectOutcome(landed);
    const requested = event.kind === "context" ? event.context.requested : null;
    const requestedKey = requested === null ? null : originKey(requested);
    // A cold snapshot belongs to one click. If the renderer also wants this
    // origin after the click, its normal config turn opens waiting sessions
    // and updates their edits. Only that delivery earns a receipt.
    const retryOrigin =
      event.kind === "click" && event.coldConfig !== undefined
        ? (event.context?.durable.origin ?? null)
        : requested;
    const followed = took(output, retryOrigin, receipt, stages);
    let configFailure: Failure | null = null;
    const waited: Array<Promise<readonly HostOutcome[]>> = [];
    const unreceived: RenderOrigin[] = [];
    if (followed.kind === "failed") {
      if (requestedKey !== null && deliveryOf(requestedKey).kind !== "received")
        configFailure = followed.failure;
    } else {
      for (const origin of followed.named) {
        const config = await configInSlot(origin, "config-subscribed", stages);
        if (originKey(origin) === requestedKey) configFailure = config.failure;
        if (config.kind === "unreceived") unreceived.push(origin);
        waited.push(config.settled);
      }
    }
    // [LAW:dataflow-not-control-flow] Observe a successful write or an
    // unrestored file through the same discovery path before effect-done.
    const afterLanding = landingFor(landed, actsOn);
    const moved =
      afterLanding.files.length === 0
        ? []
        : (stages.time("discovery", () =>
            recordTaken("landed config discovery", () =>
              world.configs.landed(afterLanding.files),
            ),
          ) ?? []);
    const reloaded: Array<Promise<readonly HostOutcome[]>> = [];
    for (const origin of moved) {
      const reload = await configInSlot(origin, "config-landed", stages);
      reloaded.push(reload.settled);
    }

    // [LAW:types-are-the-program] Each kind of effect is an act performed
    // after the slot, or an outcome its `effect-done` carries in the slot.
    // One arm per kind: a new kind fails to compile.
    const owed: Array<Promise<HostOutcome>> = [];
    const acts: HostAct[] = [];
    const owe = async (effect: Effect, outcome: EffectOutcome) =>
      void owed.push((await settleInSlot(effect, outcome, stages)).settled);
    for (const effect of output.effects)
      switch (effect.kind) {
        // [LAW:single-enforcer] On a request turn the present effect is the
        // reply, so it owes no outcome; any other turn answers no request.
        case "present":
          if (event.kind !== "request")
            await owe(effect, {
              kind: "failed",
              reason: `a ${event.kind} turn answers no request`,
            });
          break;
        // [LAW:no-silent-failure] Refused by name, and the turn's other
        // effects land.
        case UNKNOWN_TAG:
          await owe(effect, {
            kind: "refused",
            reason: noFormFor("daemon", "effect", effect.named),
          });
          break;
        case "change":
        case "approve-repo":
          await owe(effect, configOutcome);
          break;
        case "settings-commit":
          await owe(
            effect,
            sessionConfig && configOutcome.kind === "ok"
              ? { ...configOutcome, sessionConfig }
              : configOutcome,
          );
          break;
        case "run": {
          const checked = world.authorizeRun(effect, captures);
          if (checked.kind === "ok") acts.push(checked.value);
          else
            await owe(effect, {
              kind: "refused",
              reason: `run: ${checked.reason}`,
            });
          break;
        }
        case "copy":
        case "open":
        case "type-slash":
        case "launch-agent":
          acts.push(effect);
          break;
        default:
          throw new Error(
            `unhandled effect ${JSON.stringify(effect satisfies never)}`,
          );
      }

    // [LAW:single-enforcer] The performer decides what the destination means
    // for an act (src/daemon/acts.ts); the host only says which one this turn
    // acts on. Only the acts of this writer's click can leave in its reply.
    // A performer that throws, at once or later, fails only its own act.
    let before: Promise<unknown> = Promise.resolve();
    for (const act of acts) {
      const acted = before
        .then(() => afterLanding.perform(act))
        .catch(
          (error: unknown): EffectOutcome => ({
            kind: "failed",
            reason: failureOf(error).detail,
          }),
        );
      const settled = acted.then((outcome) => settleAct(act, outcome));
      if (outlives(act)) unawaited("act", () => settled);
      else {
        owed.push(settled);
        before = acted;
      }
    }
    // Acts settle outside this slot; their effect-done turns use the mailbox.
    const settled = Promise.all([
      Promise.all(waited),
      Promise.all(reloaded),
      Promise.all(owed),
    ]).then(([caused, , own]) => [...caused.flat(), ...own]);
    for (const origin of unreceived) markUnreceived(origin);
    return { settled, configFailure };
  };

  const landConfig = (
    changes: ReadonlyArray<Pick<ConfigChange, "target" | "changes">>,
    answers: readonly ApproveRepo[],
    finish: () => void,
  ): ConfigLanding => {
    try {
      if (world.closing())
        return { kind: "closing", reason: "the daemon is closing" };
      return performChanges(
        changes,
        {
          stateDir: world.stateDir,
          answers,
          said: (line) =>
            void recordTaken("trust book record", () => log("info", line)),
        },
        world.configs,
        world.writeConfigFile,
        finish,
        world.recovery,
        world.home,
      );
    } catch (thrown) {
      return { kind: "failed", reason: failureOf(thrown).detail };
    }
  };

  const notTaken = (what: string, failure: Failure): void => {
    const text = `renderer ${name}'s ${what} could not be taken: ${failure.detail}`;
    log("error", text);
    world.unheard(text);
  };

  const recordTaken = <Value>(
    what: string,
    operation: () => Value,
  ): Value | null => {
    try {
      return operation();
    } catch (thrown) {
      notTaken(what, failureOf(thrown));
      return null;
    }
  };

  // [LAW:single-enforcer] The one writer of what this renderer wrote, in its
  // turns and its teardown answers: each line once, at its own level, before the
  // turn's effects can produce further input. What this daemon cannot read of
  // a line, a level it has none of or fields it has no form for, leads the
  // line it logs, and the line shows ❓ on every bar: its severity is not
  // this daemon's to tell. A line at a level it has none of is logged at warn.
  const recordDiagnostics = (
    diagnostics: readonly Diagnostic[] | undefined,
  ): void => {
    for (const diagnostic of diagnostics ?? []) {
      const { level, unread } = heardLine(diagnostic);
      const line =
        unread === null ? diagnostic.line : `${unread}: ${diagnostic.line}`;
      try {
        log(level, line);
      } catch (thrown) {
        // A failed log sink cannot report its own failure. The daemon can
        // still show the diagnostic and the reason it could not be written.
        world.unheard(
          `renderer ${name} could not log ${line}: ${failureOf(thrown).detail}`,
        );
      }
      if (unread !== null)
        world.unclassified(`${name}: ${unread}`, `renderer ${name}: ${line}`);
    }
  };

  // [LAW:single-enforcer] Every output is taken here, the wake first, so a
  // taker that throws leaves the renderer's next turn armed. Taking never
  // fails a turn that answered: its effects are still owed their
  // `effect-done`. Answers the origins the output names that the renderer
  // was not served, which discovery now follows.
  // [LAW:no-silent-failure] A taker's throw is the daemon's, on every bar.
  const took = (
    { subscriptions, wake: nextWake, frames, stored }: Heard<RendererOutput>,
    requested: RenderOrigin | null,
    receipt: Receipt,
    stages: Stager,
  ): ConfigFollowing => {
    // [LAW:effects-at-boundaries] A failed replacement still owes its own
    // collected writes and effects. Its view and wake declarations cannot
    // replace the predecessor's, including during effect settlement.
    const adoptDemand = startFailure === null;
    if (adoptDemand)
      recordTaken("wake declaration", () => wake.declare(nextWake));
    stages.time("stored", () =>
      recordTaken("stored writes", () => collector.stores.take(stored)),
    );
    if (frames.length > 0) {
      const owed = new Set(
        frames.flatMap(({ frame }) =>
          frame.kind === "drawn" ? [frame.receipt] : [],
        ),
      );
      const settled = (
        { session, frame }: HeardFrame,
        delivered: boolean,
      ): void => {
        if (frame.kind === "drawn" && owed.delete(frame.receipt))
          receipt(
            { session, id: frame.receipt },
            delivered ? null : "no subscriber took the frame",
          );
      };
      if (
        recordTaken("frames", () => collector.frames(frames, settled)) === null
      )
        for (const frame of frames) settled(frame, false);
    }
    if (!adoptDemand) return { kind: "following", named: [] };
    const named: RenderOrigin[] = [];
    const moved = moves(origins, subscriptions, ORIGINS);
    if (moved) {
      const next = new Map<string, Delivery>();
      for (const origin of subscriptions.configs) {
        const key = originKey(origin);
        const before = deliveryOf(key);
        if (before.kind === "unfollowed") {
          named.push(origin);
          next.set(key, { kind: "scheduled" });
        } else next.set(key, before);
      }
      // A renderer has already dropped any unlisted config, even when the
      // host cannot update its discovery subscriptions.
      configs = next;
      origins = { kind: "declared", value: subscriptions };
    }
    // [LAW:no-ambient-temporal-coupling] A context or cold click retries its
    // undelivered config while the renderer still asks for that origin.
    // A feed tick cannot poll a failed follow or delivery.
    if (requested !== null) {
      const key = originKey(requested);
      if (deliveryOf(key).kind === "unreceived") {
        named.push(requested);
        configs.set(key, { kind: "scheduled" });
      }
    }
    try {
      if (moved || (requested !== null && followFailure !== null)) {
        if (
          subscriptions.configs.length > 0 ||
          followedOrigins.length > 0 ||
          followFailure !== null
        )
          follow(subscriptions.configs);
        followFailure = null;
      }
      if (followFailure !== null)
        return { kind: "failed", failure: followFailure };
      const entries = subscriptions.configSelections;
      if (moves(selected, subscriptions, SELECTIONS)) {
        world.configs.selected(entries, (origin) => {
          const delivered = deliveryOf(originKey(origin));
          return delivered.kind === "received" ? delivered.config : undefined;
        });
        selected = { kind: "declared", value: subscriptions };
      }
      // Plugin sources and folders can only refer to origins the host now
      // follows. Publish demand after resolving the selected observations.
      if (
        moves(demand, subscriptions, DEMAND) &&
        recordTaken("subscriptions", () =>
          collector.subscribed(subscriptions),
        ) !== null
      )
        demand = { kind: "declared", value: subscriptions };
      return { kind: "following", named };
    } catch (thrown) {
      for (const origin of named) markUnreceived(origin);
      const failure = failureOf(thrown);
      followFailure = failure;
      notTaken("configs", failure);
      return { kind: "failed", failure };
    }
  };

  const markUnreceived = (origin: RenderOrigin): void => {
    const key = originKey(origin);
    if (deliveryOf(key).kind === "scheduled")
      configs.set(key, { kind: "unreceived" });
  };

  // [LAW:one-source-of-truth] An origin's `config`, made from what discovery
  // holds as its slot comes up. One discovery no longer follows (the
  // renderer let it go before the slot) has nothing to hand in: its reason
  // left first.
  const configMade =
    (origin: RenderOrigin) =>
    (): Made<Extract<Notification, { kind: "config" }>> => {
      const config = world.configs.snapshotOf(origin);
      return config === null
        ? {
            kind: "abandoned",
            message: "the renderer let the origin go",
            detail: `origin ${JSON.stringify(originKey(origin))} is no longer followed`,
          }
        : { kind: "event", event: { kind: "config", origin, config } };
    };
  // An origin's `config` turn in the slot of the turn that named it or moved
  // it: settled once that turn's own acts have.
  const configInSlot = async (
    origin: RenderOrigin,
    why: ConfigWhy,
    slot: Stager,
  ): Promise<ConfigTurn> => {
    let made: Made<Event>;
    try {
      made = configMade(origin)();
    } catch (thrown) {
      made = failureOf(thrown);
      record(null, [["why", why]], unanswered(made, 0).turn);
    }
    // [LAW:no-silent-failure] An origin let go before its slot ran nothing
    // that waited on it, so the turn that named it did not do what it asked.
    if (made.kind !== "event")
      return {
        kind: "unreceived",
        failure: made,
        settled: Promise.resolve([{ kind: "failed", reason: made.message }]),
      };
    const input = stamped(made);
    const { received, turn, settled } = await inSlot(
      input,
      0,
      ACTS_ON_DAEMON,
      slot.under(CONFIG_WHY[why]),
    );
    record(input.event, [["why", why]], turn);
    // A config failure belongs to the turn that requested its delivery.
    const failure = turn.kind === "threw" ? turn.failure : null;
    const threw: readonly EffectOutcome[] =
      failure === null
        ? []
        : [{ kind: THREW_AS[failure.kind], reason: failure.message }];
    const outcomes = settled.then((outcomes) => [...threw, ...outcomes]);
    return received
      ? { kind: "received", failure, settled: outcomes }
      : { kind: "unreceived", failure: turn.failure, settled: outcomes };
  };

  // [LAW:no-silent-failure] Each effect's outcome goes back to the renderer
  // that returned it, as its `effect-done` turn. An act's failure that no
  // session's bar can hold — one with no session, or one whose renderer has
  // ended — is the daemon's, on every bar. The trust book's answer lands with
  // the turn's changes, and its failure is theirs.
  const doneOf = (
    effect: Pick<Effect, "id" | "session">,
    outcome: EffectOutcome,
  ): MadeEvent<Notification> => ({
    kind: "event",
    event: {
      kind: "effect-done",
      session: effect.session,
      of: effect.id,
      outcome,
    },
  });
  // [LAW:effects-at-boundaries] The write can acknowledge a daemon event
  // after its renderer has gone. Only the local receipt needs the generation
  // that issued it.
  const settling =
    (receipt: Receipt): SettlePresentation =>
    (present, reason) => {
      if (reason === null) world.acknowledgeDisplayed(present.displayedEvents);
      receipt(present, reason);
    };
  // Worker-local effect IDs start again at boot. A socket can finish after
  // its worker exits, or while the replacement's start is heading the mailbox.
  const receiptFor =
    (issuer: number): Receipt =>
    (effect, reason) => {
      if (issuer !== generation) return;
      const retired = "the renderer that drew the frame has ended";
      unawaited("frame receipt", () =>
        deliver(
          "effect-done",
          () =>
            issuer === generation
              ? doneOf(
                  effect,
                  reason === null ? { kind: "ok" } : { kind: "failed", reason },
                )
              : { kind: "down", message: retired, detail: retired },
          [["effect", String(effect.id)]],
        ),
      );
    };
  // [LAW:single-enforcer] Where an effect's refusal or failure is said, for
  // every kind of effect: a renderer that answered its `effect-done` puts one
  // it shows on the bar of the session it names, so any other is said on
  // every bar instead.
  const sayUnsettled = (
    effect: Pick<Effect, "kind" | "session">,
    outcome: EffectOutcome,
    heard: Delivered,
  ): void => {
    if (outcome.kind !== "failed" && outcome.kind !== "refused") return;
    if (
      SHOWN_BY_ITS_RENDERER[effect.kind] &&
      effect.session !== null &&
      heard.kind === "answered"
    )
      return;
    if (isEnvironmentOutput(outcome)) world.unheard(outcome.reason, true);
    else world.unheard(outcome.reason);
  };
  // An act's, once it ended: its `effect-done` joins the mailbox.
  const settleAct = async (
    effect: HostAct,
    ended: HostOutcome,
  ): Promise<HostOutcome> => {
    // The renderer is told `ok` of an act handed to the desktop: the daemon's
    // part of it is done. What the desktop then does is its own to tell.
    const outcome: EffectOutcome =
      ended.kind === "desktop" ? { kind: "ok" } : ended;
    // [LAW:no-ambient-temporal-coupling] A later poll must see a failed
    // act even when its effect-done is still queued behind another session.
    if (outcome.kind === "failed" || outcome.kind === "refused")
      polls.forget(effect.session);
    const delivered = await deliver(
      "effect-done",
      () => doneOf(effect, outcome),
      [["effect", String(effect.id)]],
    );
    sayUnsettled(effect, outcome, delivered);
    return ended;
  };
  // A change's or a refused present's, in the slot of the turn that
  // returned it: settled once that `effect-done` turn's own acts have.
  const settleInSlot = async (
    effect: Effect,
    outcome: EffectOutcome,
    slot: Stager,
  ): Promise<{ readonly settled: Promise<EffectOutcome> }> => {
    const input = stamped(doneOf(effect, outcome));
    const { turn, settled } = await inSlot(
      input,
      0,
      ACTS_ON_DAEMON,
      slot.under("done"),
    );
    record(input.event, [["effect", String(effect.id)]], turn);
    faultOnBars(input.event, turn);
    sayUnsettled(effect, outcome, deliveredOf(turn));
    return { settled: settled.then(() => outcome) };
  };

  // A turn's line, when it learned something or failed: `event` is null when
  // its make threw, so no input was made.
  const record = (
    event: Event | null,
    about: TurnRecord,
    delivered: TakenTurn,
  ): void => {
    const head: TurnRecord = [
      ["renderer", name],
      ...(event === null
        ? ([["input", "-"]] as const)
        : [
            ["input", event.kind] as const,
            ...factOf("sid", sessionOfEvent(event)),
          ]),
      ...about,
      ...factOf("took", tookOf(delivered.turnMs)),
    ];
    switch (delivered.kind) {
      case "answered":
        if (delivered.record.some((field) => !isPollFact(field)))
          log("info", eventLine("turn", [...head, ...delivered.record]));
        return;
      case "threw":
        // [LAW:single-enforcer] The supervisor identifies interrupted
        // inputs and counts those refused while no worker was live.
        if (delivered.failure.kind === "down") return;
        // [LAW:no-silent-failure] No turn's failure is left unhandled.
        log(
          LEVEL[delivered.failure.kind],
          eventLine("turn", [
            ...head,
            ...delivered.record,
            ["error", delivered.failure.detail],
          ]),
        );
    }
  };
  // [LAW:no-silent-failure] A turn's fault is whoever holds its outcome to
  // say. One the host holds for no one, a delivery's or an effect-done's, is
  // an error on every bar when the renderer met it, one per renderer and
  // input however often it recurs: an input it cannot take keeps what it
  // would have changed from its bars. One the renderer never saw, `event`
  // null, is no fault of the renderer's.
  const faultOnBars = (event: Event | null, delivered: TakenTurn): void => {
    if (
      delivered.kind === "threw" &&
      delivered.failure.kind === "threw" &&
      event !== null
    )
      clock.failed(
        `renderer ${name} ${event.kind}`,
        new CrossedFailure(delivered.failure),
      );
  };

  // One input through its slot: made there, and answered, its acts still
  // settling. `event` is null when its make failed, so no input was made.
  const throughSlot = (
    make: () => Made<BeforeDiscovery | Command>,
    { kind, actsOn, at, pending, stages }: Admission,
  ): Promise<{ readonly event: Event | null; readonly slotted: Slotted }> => {
    const release = pending();
    return inMailbox(
      kind,
      async (queuedMs, holds) => {
        // Discovery a slot borrowed for its input, and what it gives back.
        let borrowed: Borrowed = KEPT;
        const borrow = (wanted: Subscriptions["configs"]): void => {
          borrowed = { kind: "borrowed", restore: followedOrigins };
          follow(wanted);
        };
        try {
          // [LAW:no-silent-failure] A make that threw is the turn's failure.
          let made: Made<Event>;
          try {
            const captured = make();
            if (captured.kind === "event") {
              const { event } = captured;
              if (event.kind === "click") {
                const restored = world.recovery.recover();
                if (restored.length) {
                  for (const origin of world.configs.landed(restored)) {
                    const reload = await configInSlot(
                      origin,
                      "config-landed",
                      stages,
                    );
                    if (reload.failure)
                      throw new CrossedFailure(reload.failure);
                  }
                }
              }
              if (event.kind === "start") {
                // Discovery can acquire some watches before it fails.
                const ready = prepareStart(event, borrow);
                made = { ...captured, event: ready };
              } else if (
                event.kind === "click" &&
                event.context !== null &&
                deliveryOf(originKey(event.context.durable.origin)).kind !==
                  "received"
              ) {
                const origin = event.context.durable.origin;
                // [LAW:effects-at-boundaries] Borrow discovery until this click lands.
                // Its renderer then declares the config it retained, as on a draw.
                if (
                  !followedOrigins.some(
                    (held) => originKey(held) === originKey(origin),
                  )
                )
                  borrow([...followedOrigins, origin]);
                const config = configMade(origin)();
                if (config.kind !== "event") made = config;
                else
                  made = {
                    ...captured,
                    event: { ...event, coldConfig: config.event.config },
                  };
              } else made = { ...captured, event };
            } else made = captured;
          } catch (thrown) {
            made = failureOf(thrown);
          }
          if (made.kind !== "event") {
            // A start that was never made is known by its place alone.
            if (at === "first") endedStart({ kind: "threw", failure: made });
            return { event: null, slotted: unanswered(made, queuedMs) };
          }
          if (
            startFailure !== null &&
            made.event.kind !== "start" &&
            made.event.kind !== "effect-done"
          )
            return { event: null, slotted: unanswered(startFailure, queuedMs) };
          holds(made.event.kind);
          const slotted = await inSlot(
            stamped(made),
            queuedMs,
            actsOn,
            stages,
            made.event.kind === "click" ? made.runEvidence : undefined,
          );
          // An answered start keeps what it borrowed. A click gives back to
          // what its generation declares, or what it found when none.
          if (made.event.kind === "start" && slotted.turn.kind === "answered")
            borrowed = KEPT;
          if (
            made.event.kind === "click" &&
            borrowed.kind === "borrowed" &&
            origins.kind === "declared"
          )
            borrowed = { kind: "borrowed", restore: origins.value.configs };
          return { event: made.event, slotted };
        } finally {
          // Config effects land inside the slot. Keep their discovery holds
          // until then, and restore previous demand before another input.
          if (borrowed.kind === "borrowed") {
            const { restore } = borrowed;
            recordTaken("restore config demand", () => follow(restore));
          }
          // [LAW:no-ambient-temporal-coupling] Release before the mailbox can
          // select another slot, including when this click was refused.
          release();
        }
      },
      at,
    );
  };
  // One input from its arrival to its settling: its acts settled after its
  // slot.
  const taken = async (
    make: () => Made<BeforeDiscovery | Command>,
    admission: Admission,
  ): Promise<{ readonly event: Event | null; readonly turn: HostTurn }> => {
    const { event, slotted } = await throughSlot(make, admission);
    return {
      event,
      turn: { ...slotted.turn, settled: await slotted.settled },
    };
  };
  const answer = async (
    kind: BeforeDiscovery["kind"],
    make: () => Made,
    poll?: PollTrace,
  ): Promise<HostTurn> => {
    poll?.waiting(history);
    const { turn } = await taken(make, daemonInput(kind, "last"));
    poll?.took(name, kind, turn);
    return turn;
  };
  const answerClick = async (
    session: SessionId | null,
    actsOn: ActsOn,
    make: () => MadeClick,
  ): Promise<ClickTurn> => {
    // [LAW:nothing-unseen] One recorder takes every turn the click's slot
    // runs; no other input's event reads stages, so a tick that draws pays no
    // clock reads for them.
    polls.forget(session);
    const { stager, stages } = stagerOver(clock, recordTaken);
    const { turn } = await taken(make, {
      kind: "click",
      actsOn,
      at: "last",
      pending: session === null ? NO_PENDING_CLICK : pendingClick(session),
      stages: stager,
    });
    return { ...turn, stages: stages() };
  };
  // [LAW:nothing-unseen] An input no event of its own records is recorded
  // here, as it was made in its slot.
  const recorded = async (
    kind: BeforeDiscovery["kind"],
    at: Place,
    make: () => Made,
    about: TurnRecord,
  ): Promise<{ readonly event: Event | null; readonly turn: HostTurn }> => {
    const taking = await taken(make, daemonInput(kind, at));
    record(taking.event, about, taking.turn);
    return taking;
  };
  const deliver = async (
    kind: BeforeDiscovery["kind"],
    make: () => Made,
    about: TurnRecord,
  ): Promise<Delivered> => {
    if (kind === "config" || kind === "viewers") polls.forget(null);
    const { event, turn } = await recorded(kind, "last", make, about);
    faultOnBars(event, turn);
    return deliveredOf(turn);
  };
  // [LAW:no-silent-failure] A turn's settling nothing awaits is the clock's,
  // whose report puts what it threw on every bar: one made by `settling`, or
  // one already running that it hands over.
  const unawaited = (what: string, settling: () => Promise<unknown>): void =>
    clock.detach(`renderer ${name} ${what}`, settling);
  // [LAW:single-enforcer] A command uses the same slot and lands every
  // part of its turn before its caller can use the result.
  const command = async <C extends Command>(
    event: C,
    until?: AbortSignal,
  ): Promise<ReplyTo<C["kind"]>> => {
    // [LAW:no-ambient-temporal-coupling] An ask ends with its wait: one no one
    // waits for any more takes no turn of the renderer's.
    let made = true;
    const { turn } = await taken(
      () => {
        if (until?.aborted !== true) return { kind: "event", event };
        made = false;
        return {
          kind: "abandoned",
          message: "its asker stopped waiting",
          detail: `${commandLabel(event)} was not made: its asker stopped waiting`,
        };
      },
      daemonInput(event.kind, "last"),
    );
    if (!made) throw until?.reason;
    if (turn.kind === "threw") {
      const label = commandLabel(event);
      const fields: TurnRecord = [
        ...factOf("took", tookOf(turn.turnMs)),
        ...finalizationFields(turn),
        ["error", turn.failure.detail],
      ];
      throw new CrossedFailure({
        ...turn.failure,
        message: `${label} threw: ${turn.failure.message}`,
        detail: eventLine(`${label} threw`, fields),
      });
    }
    // [LAW:types-are-the-program] exception: inSlot admits the corresponding
    // reply before landing. The shared turn type cannot carry that correlation.
    return turn.reply as ReplyTo<C["kind"]>;
  };
  const moved = (origins: readonly RenderOrigin[]): void => {
    if (origins.length) polls.forget(null);
    for (const origin of origins)
      unawaited("config", () =>
        deliver("config", configMade(origin), [["why", "config-moved"]]),
      );
  };
  const stats = (): MailboxStats => ({
    holder: holder?.input ?? null,
    heldMs: holder === null ? 0 : elapsedMs(clock, holder.since),
    queued: history.queued,
  });
  // [LAW:single-enforcer] The one timer the renderer's turns are scheduled
  // by: its `due` is an input like any other, made in its slot, and refused
  // once the wake has closed.
  // [LAW:no-ambient-temporal-coupling] The mailbox bounds the ordinary turns
  // ahead of a `due`. Its input carries any pending clicks so the renderer
  // can leave those sessions' menus alone. Its acts settle outside the slot.
  const wake: RendererWake = new RendererWake({
    clock,
    task: `renderer ${name} wake`,
    due: async () => {
      const {
        event,
        slotted: { turn, settled },
      } = await throughSlot(
        () =>
          wake.closed()
            ? {
                kind: "closing",
                message: "the daemon is closing",
                detail: "a due made after the renderer's wake closed",
              }
            : {
                kind: "event",
                event: {
                  kind: "due",
                  pendingClicks: [...pendingClicks.keys()],
                },
              },
        daemonInput("due", "scheduled"),
      );
      unawaited("due acts", () => settled);
      record(event, [], turn);
      return turn;
    },
    // Each failed `due` is its own turn's line: the run is said once, on
    // every bar.
    said: (text) => world.unheard(text),
    log: (text) => log("info", text),
  });
  return {
    name,
    forgetPolls: (session) => polls.forget(session),
    reuse: (req, document, poll) => {
      poll?.waiting(history);
      const frame = polls.current(req, document, readingsAt(clock));
      return (
        frame && {
          ...frame,
          taken: () => world.acknowledgeDisplayed(frame.displayedEvents),
        }
      );
    },
    recordingBoundary: (operation) =>
      inMailbox("recording", async (queued, holds, since) => {
        polls.forget(null);
        holds("recording");
        // [LAW:nothing-unseen] A recording restart occupies the mailbox
        // without a renderer turn. Its remote timings stay null.
        history.begin("recording", null, queued, since);
        try {
          return await operation();
        } finally {
          history.end(null, null);
        }
      }),
    answer,
    answerClick,
    deliver,
    // Its caller holds its outcome, and ends the renderer on its fault.
    start: async (make, about) =>
      (await recorded("start", "first", make, about)).turn,
    command,
    moved,
    stats,
    closeWake: () => wake.close(),
    wrote: recordDiagnostics,
  };
}

const factOf = (name: string, value: string | null): TurnRecord =>
  value === null ? [] : [[name, value]];
const tookOf = (turnMs: number | null): string | null =>
  turnMs === null ? null : `${turnMs}ms`;
const listOf = (name: string, values: readonly string[]): TurnRecord =>
  values.length === 0 ? [] : [[name, values.join(",")]];

interface Admission {
  readonly kind: Event["kind"];
  readonly actsOn: ActsOn;
  readonly at: Place;
  // What the input holds until its slot ends: taking it returns its release.
  readonly pending: () => Release;
  readonly stages: Stager;
}
// An input that is no click holds no session's click pending.
const NO_PENDING_CLICK = (): Release => () => {};
const daemonInput = (kind: Event["kind"], at: Place): Admission => ({
  kind,
  actsOn: ACTS_ON_DAEMON,
  at,
  pending: NO_PENDING_CLICK,
  stages: UNTIMED,
});

type Borrowed =
  | { readonly kind: "kept" }
  | { readonly kind: "borrowed"; readonly restore: Subscriptions["configs"] };
const KEPT: Borrowed = { kind: "kept" };

// [LAW:nothing-unseen] What an input moved of the sessions its renderer
// holds, on its turn's line: a bar that comes up without its settings reads
// apart as handed empty files, handed nothing, or let go of.
const movedFacts = ({ released, handed }: EventInput): TurnRecord => [
  ...listOf("released", released),
  ...listOf(
    "handed",
    handed.map(({ session }) => session),
  ),
];

// [LAW:single-enforcer] An input as its slot comes up: the event made then,
// and the clock's two readings, read then, never at its arrival.
// [LAW:no-ambient-temporal-coupling] `stamped` is called only in a slot.
// [LAW:single-enforcer] The one place the renderer's holding moves: as an
// input is stamped, in its slot, past every refusal, right before it is sent,
// so no input made earlier and sent later can miss a hand-off or carry a
// stale one, and no input refused moves the ledger.
const stampedOf =
  (clock: Pick<Timekeeper, "now" | "monotonic">, stores: SlotStores) =>
  (made: MadeEvent): EventInput => ({
    kind: "event",
    event: made.event,
    ...stores.moved(holdingMoveOf(made.event)),
    ...readingsAt(clock),
  });
