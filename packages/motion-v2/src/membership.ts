import {
  describe as describeWork,
  type Inspection,
  type TimedRequests,
} from "./inspection.js";
import { traces, type TraceChanges, type Cause } from "./trace.js";
import { responses, type Control } from "./responses.js";
import { watches, type Watch } from "./watch.js";
import {
  save,
  saved,
  assembly,
  Unsupported,
  type Seed,
  type Checkpoint,
  type Pair,
  type Continuation,
} from "./continuation.js";
import type { Additions } from "./declaration.js";
import type { Busy, Outcome, Fault } from "./outcome.js";
import {
  activation,
  queued,
  schedule,
  type Timing,
  type Request,
} from "./schedule.js";
import { clock, type ClockState } from "./clock.js";
import { captureQuantity, type Step, type Interval } from "./description.js";
import {
  streams,
  issued,
  type Issued,
  type Evidence,
  type Cursor,
  type Readers,
  type Payload,
  type Producers,
} from "./occurrence.js";
import { dependencies } from "./dependencies.js";
import { provision, Refusal, NumericalFault } from "./provision.js";
import {
  registry,
  isSlot,
  receivingOwner,
  type Identity,
  type Claimable,
  type Lifetime,
  type Location,
  type Reading,
  type Reference,
  type Query,
  type Local,
} from "./access.js";
import {
  requirements,
  type Claim,
  type Declarations,
  type Endpoints,
  type Provider,
} from "./requirements.js";
import type { Operation } from "./description.js";
import type { Projection } from "./operation.js";
import {
  proposal,
  type Edit,
  type TimedEdit,
  type Bindings,
  type Selection,
} from "./edit.js";
import {
  borrow,
  type Batch,
  type Scalar,
  type Description,
  type Retention,
} from "./values.js";

export interface Observations<
  W extends symbol,
  Stamp extends object,
  Extra extends object = object,
> {
  readonly watch: Watch<W, Stamp>;
  readonly trace: TraceChanges<W, Stamp>;
  readonly control: Control<W, Stamp>;
  inspect(): Outcome<Inspection<W> & Extra> & Stamp;
  claimAt(slot: Claimable<W>): Outcome<Claim<W> | undefined> & Stamp;
  read<T>(target: Reading<W, T>): Outcome<T> & Stamp;
  borrow<T, V extends Scalar, R>(
    target: Reading<W, T>,
    select: (value: T) => ArrayLike<V>,
    use: (batch: Batch<V>) => R,
  ): Outcome<R> & Stamp;
  evaluate<T>(query: Query<W, T>): Outcome<T> & Stamp;
}

// [LAW:single-enforcer] The scope distinguishes worlds statically. Actual authority
// is the exact reference enrolled in this world's current membership.
function open<W extends symbol, Timed extends boolean = false>(
  _scope: W,
  timing?: Timing<W> & { snapshot: () => ClockState },
) {
  const members = registry<W>();
  const required = requirements<W>();
  const graph = dependencies<W>(timing?.pending);
  const events = streams();
  const observers = watches(members);
  const log = traces(members);
  function subscribe<const P extends Producers<W>>(
    ...sources: P
  ): Outcome<Cursor<Payload<P[number]>>> {
    return access(sources, () =>
      events.subscribe(sources, members.emits, revision),
    );
  }
  let revision = 0;
  let edits = 0;
  const replies = responses<W>(
    (controller, action) => change<undefined>(controller, action, controller),
    () => revision,
    () => {
      const next = timing?.pending.next;
      return !!next && queued(next) && next.tick === timing?.tick().value;
    },
  );
  let stopped: "disposed" | Fault | undefined;
  const interrupted = Symbol("world unavailable");
  let busy: Busy | undefined;

  function exclusive<T>(cause: Busy, perform: () => T): T {
    const previous = busy;
    busy = cause;
    try {
      return perform();
    } finally {
      busy = previous;
    }
  }

  function ended(target: object) {
    return {
      accepted: false,
      cause: "disposed world",
      target,
      revision,
    } as const;
  }
  function unavailable(target: object) {
    return stopped === "disposed" ? ended(target) : stopped;
  }
  function enter<T>(target: object, use: () => Outcome<T>): Outcome<T> {
    if (busy) return { accepted: false, target, revision, cause: busy };
    return use();
  }
  function access<T>(target: object, use: () => Outcome<T>): Outcome<T> {
    return unavailable(target) ?? enter(target, use);
  }

  function accepted<T>(result: T, at = revision): Outcome<T> {
    return { accepted: true, revision: at, result };
  }
  function resolve<Use, R>(
    target: object,
    stored: Use | undefined,
    use: (stored: Use) => Outcome<R>,
  ): Outcome<R> {
    return access<R>(target, () => {
      if (!stored)
        return {
          accepted: false,
          target,
          revision,
          cause: "inactive reference",
        };
      return use(stored);
    });
  }
  function observations<Stamp extends object, Extra extends object>(
    stamp: () => Stamp,
    requests: () => Extra,
  ): Observations<W, Stamp, Extra> {
    // Idle time can advance without a revision. Capture both before
    // application code can accept another edit or interval.
    function observe<Input, T>(
      target: object,
      source: Input | undefined,
      read: (value: Input) => T,
    ): Outcome<T> & Stamp {
      const at = revision,
        when = stamp();
      const result = resolve(target, source, (value) =>
        accepted(read(value), at),
      );
      return { ...result, ...when };
    }
    const trace = log.register(stamp, () => revision);
    const register = observers.register(() => revision, stamp);
    const watch: Watch<W, Stamp> = (inputs, measure, notify) =>
      access(inputs, () =>
        exclusive("delivering observations", () =>
          register(inputs, measure, notify),
        ),
      );
    return {
      watch,
      trace: (inputs, notify) =>
        access(inputs, () =>
          exclusive("delivering observations", () => trace(inputs, notify)),
        ),
      control: replies.control(watch),
      inspect: function inspect() {
        return observe(inspect, members, (registry) =>
          Object.assign(
            describeWork(
              registry.identities(),
              required.uses(),
              graph.installed,
              graph.trigger,
              replies.waiting,
            ),
            requests(),
          ),
        );
      },
      claimAt(slot) {
        return observe(
          slot,
          isSlot(slot) ? members.value(slot) : undefined,
          () => required.claimAt(slot),
        );
      },
      read<T>(target: Reading<W, T>) {
        return observe(target, members.value(target), (stored) =>
          stored.read(),
        );
      },

      borrow(target, select, use) {
        return observe(target, members.value(target), (stored) =>
          exclusive("provider read in progress", () =>
            borrow(select(stored.read()), use),
          ),
        );
      },
      evaluate<T>(query: Query<W, T>) {
        return observe(query, members.query(query), (evaluate) =>
          evaluate(members.sample),
        );
      },
    };
  }

  // [LAW:single-enforcer] A provider may trigger edits during preparation.
  // A published change must become visible as one complete revision.
  function commit<T>(
    publish: (acceptedRevision: number) => T,
    at = revision + 1,
  ) {
    return exclusive("publication in progress", () => {
      const result = publish(at);
      revision = at;
      return accepted(result);
    });
  }

  function provisioning() {
    return provision(
      () => {
        if (stopped) throw interrupted;
      },
      (action) => exclusive("publication in progress", action),
      (action) => exclusive("provider read in progress", action),
    );
  }

  function change<const R extends Selection<W>>(
    target: object,
    request:
      | Exclude<Request<W>, { kind: "event" }>
      | (Extract<Request<W>, { kind: "event" }> & {
          readonly emit: ReturnType<typeof events.recording>["emit"];
        })
      | ((edit: TimedEdit<W>) => R)
      | {
          readonly advance: (
            revision: number,
            events?: Evidence,
            facts?: Issued,
          ) => void;
          readonly interval?: Interval;
        },
    controller?: object,
    seed?: Seed<W>,
  ): Outcome<Bindings<R>> {
    return access<Bindings<R>>(target, () => {
      const resources = provisioning();
      const round = typeof request !== "function" && "advance" in request;
      edits++;
      try {
        const plan = proposal<W, R>(
          members,
          required,
          graph,
          resources,
          round ? undefined : request,
          timing,
          round ? request.interval : undefined,
          seed,
        );
        const stoppedAt = unavailable(target);
        if (stoppedAt) return stoppedAt;
        if (plan.cause) return { accepted: false, ...plan, revision };
        const conflict = exclusive("checking requirements", plan.check);
        if (conflict) return { accepted: false, ...conflict, revision };
        const notify = exclusive("delivering observations", () => {
          if (log.active) log.prepare(plan.prepared, plan.retiring);
          return observers.prepare(plan.prepared, plan.retiring);
        });
        resources.accept();
        const facts = log.active ? issued() : undefined;
        const published = commit((at) => {
          const retiring = facts
            ? members.producers(plan.retiring)
            : plan.retiring;
          const result = plan.publish(at);
          if (round) request.advance(at, plan.evidence, facts);
          if (timing && plan.retiring.size) {
            const tick = timing.tick();
            if (
              !round &&
              typeof request !== "function" &&
              request.kind === "event"
            )
              request.emit(
                request.owner,
                tick,
                { offset: timing.step, payload: request.payload },
                at,
                facts,
              );
            for (const target of retiring)
              events.retire(target, "withdrawn", at, tick, facts);
          }
          return result;
        }, seed?.revision);
        if (facts)
          exclusive("delivering observations", () => {
            const cause: Cause<W> = round
              ? request.interval
                ? { kind: "interval", interval: request.interval }
                : { kind: "calculation" }
              : typeof request !== "function"
                ? {
                    kind: request.kind,
                    owner: request.owner,
                    cause: request.cause,
                  }
                : controller
                  ? { kind: "response", controller }
                  : { kind: "edit" };
            log.publish({ ...plan.trace(), ...facts, revision, cause });
          });
        if (notify) exclusive("delivering observations", notify);
        // An input may have been consumed or cancelled without changing any
        // observed value. Responses behind it can now take their turn.
        replies.drain();
        return published;
      } catch (error) {
        const stoppedAt = unavailable(target);
        if (stoppedAt) return stoppedAt;
        if (error instanceof NumericalFault && timing) {
          stopped = Object.freeze<Fault>({
            accepted: false,
            cause: "numerical fault",
            target: error.target,
            error: exclusive("provider read in progress", () =>
              error.diagnose(),
            ),
            revision,
            tick: timing.tick(),
          });
          return stopped;
        }
        if (error instanceof Unsupported) return error.outcome(revision);
        if (!(error instanceof Refusal)) throw error;
        return {
          accepted: false,
          cause: "provider refused",
          target: error.target,
          error: error.error,
          revision,
        };
      } finally {
        edits--;
        resources.rollback();
      }
    });
  }

  function one<T extends Lifetime<W>>(
    target: object,
    add: (edit: Edit<W>) => Local<T>,
  ): Outcome<T> {
    const changed = change(target, (d) => [add(d)] as const);
    return changed.accepted
      ? accepted(changed.result[0], changed.revision)
      : changed;
  }

  function edit(
    describe: (draft: TimedEdit<W>) => undefined,
  ): Outcome<undefined>;
  function edit<const R extends ReadonlyArray<Local<Lifetime<W>>>>(
    describe: (draft: TimedEdit<W>) => R,
  ): Outcome<Bindings<R>>;
  function edit(
    describe: (draft: TimedEdit<W>) => Selection<W>,
  ): Outcome<unknown> {
    return change(describe, describe);
  }

  function dispose(): Outcome<undefined> {
    if (stopped === "disposed") return ended(dispose);
    const finish = log.active ? log.disposal() : undefined;
    const result = enter(dispose, () =>
      commit((at) => {
        stopped = "disposed";
        if (timing)
          events.dispose(
            at,
            timing.tick(),
            finish && { facts: finish.facts, producers: members.producers() },
          );
        observers.dispose();
        graph.dispose();
        members.dispose(at);
        return undefined;
      }),
    );
    if (result.accepted) {
      finish?.deliver(revision);
      replies.drain();
    }
    return result;
  }

  let calculating = false;
  // Only start consuming an elapsed budget after entering the world.
  // A nested or disposed request must leave all pending time untouched.
  function run(
    begin: () => number | undefined,
    progress: (count: number) => void,
    timed?: {
      next: () => Interval;
      emit: ReturnType<typeof events.recording>["emit"];
      record: ReturnType<typeof events.recording>["record"];
    },
  ): Outcome<undefined> {
    if (replies.active)
      return {
        accepted: false,
        cause: "responses in progress",
        target: calculate,
        revision,
      };
    if (calculating)
      return {
        accepted: false,
        cause: "calculation in progress",
        target: calculate,
        revision,
      };
    return access(calculate, () => {
      calculating = true;
      try {
        let remaining = begin();
        if (remaining === undefined) return accepted(undefined);
        let last = revision;
        for (;;) {
          const request = timed && timing?.pending.next;
          const tick = request && timing?.tick().value;
          if (request && timed && timing && tick === activation(request)) {
            if (request.kind === "end wake" && !remaining) break;
            if (request.kind === "wake" || request.kind === "end wake") {
              graph.wake(request);
              continue;
            }
            const outcome = change<undefined>(
              request.owner,
              request.kind === "event"
                ? { ...request, emit: timed.emit }
                : request,
            );
            if (!outcome.accepted) return outcome;
            last = outcome.revision;
            const closed = unavailable(calculate);
            if (closed) return closed;
            continue;
          }
          if (!remaining) break;
          if (!graph.pending(timed ? "interval" : "direct")) {
            const count =
              request && tick !== undefined
                ? Math.min(remaining, activation(request) - tick)
                : remaining;
            progress(count);
            remaining -= count;
            continue;
          }
          const interval = timed?.next();
          const result = change<undefined>(calculate, {
            advance(at, events, facts) {
              if (interval && events)
                timed?.record(events, interval, at, facts);
              progress(1);
            },
            interval,
          });
          if (!result.accepted) return result;
          // A controller can have accepted a later edit before change returns.
          last = result.revision;
          remaining--;
          const closed = unavailable(calculate);
          if (closed && (remaining || timing?.pending.next)) return closed;
        }
        return accepted(undefined, last);
      } finally {
        calculating = false;
      }
    });
  }
  function calculate() {
    return run(
      () => 1,
      () => {},
    );
  }
  function checkpoint<const E extends readonly Scalar[]>(
    request: Continuation,
    ...readers: Readers<E>
  ): Outcome<Checkpoint<W, Timed, E>> {
    return access<Checkpoint<W, Timed, E>>(checkpoint, () => {
      if (edits || calculating)
        return {
          accepted: false,
          cause: calculating ? "calculation in progress" : "edit in progress",
          target: checkpoint,
          revision,
        };
      return exclusive("continuation in progress", () => {
        try {
          const { guarantee, version } = request;
          if (guarantee !== "exact")
            return new Unsupported(checkpoint, "unsupported guarantee").outcome(
              revision,
              guarantee,
            );
          if (replies.blocked)
            throw new Unsupported(
              replies.blocked,
              "queued controller response",
            );
          return accepted(
            save(
              revision,
              version,
              members,
              graph.execution(),
              events.capture(readers),
              timing?.snapshot(),
              timing?.pending.inspect(),
            ) as Checkpoint<W, Timed, E>,
          );
        } catch (error) {
          if (error instanceof Unsupported) return error.outcome(revision);
          if (error instanceof Refusal)
            return {
              accepted: false,
              cause: "provider refused",
              target: error.target,
              error: error.error,
              revision,
            };
          throw error;
        }
      });
    });
  }
  const world = {
    calculate,
    get fault() {
      return stopped === "disposed" ? undefined : stopped;
    },
    get needsCalculation() {
      return !stopped && graph.pending("direct");
    },
    dispose,
    get revision() {
      return revision;
    },

    slot<T>(description: Description<T>, ...policy: Retention<T>) {
      return one(description, (draft) => draft.slot(description, ...policy));
    },

    install<T>(description: Description<T>, ...policy: Retention<T>) {
      return one(description, (draft) => draft.install(description, ...policy));
    },

    admit<T, Next = T>(allocate: () => Location<T, Next>) {
      return one(allocate, (draft) => draft.admit(allocate));
    },

    set<T, Next = T>(target: Reference<W, T, Next>, next: NoInfer<Next>) {
      return change(target, (edit) => edit.set(target, next));
    },

    bind<
      I,
      O,
      const D extends Declarations,
      const P extends Endpoints<W, NoInfer<D>>,
    >(
      operation: Operation<I, O>,
      roles: D,
      provider: Provider<D, P>,
      project: NoInfer<Projection<D, P, I>>,
    ): Outcome<Query<W, O>> {
      return one(provider, (draft) =>
        draft.bind(operation, roles, provider, project),
      );
    },

    connect<const D extends Declarations, P extends Endpoints<W, NoInfer<D>>>(
      roles: D,
      provider: Provider<D, P>,
    ): Outcome<Lifetime<W>> {
      return one(provider, (draft) => draft.connect(roles, provider));
    },

    withdraw(target: Lifetime<W>) {
      return change(target, (draft) => draft.withdraw(target));
    },

    replace<U>(
      target: Lifetime<W>,
      replacement: Description<U>,
      ...policy: Retention<U>
    ) {
      // A single replacement already has its complete withdrawal set.
      // In a grouped edit a later withdrawal can release the same target.
      const owner = receivingOwner(target);
      return resolve<unknown, Reference<W, U>>(
        target,
        members.get(owner),
        () => {
          const conflict = required.releaseConflict(new Set([owner]));
          if (conflict) return { accepted: false, ...conflict, revision };
          return one(target, (draft) =>
            draft.replace(target, replacement, ...policy),
          );
        },
      );
    },
  };

  return {
    world,
    checkpoint,
    resumeReaders: (
      saved: Parameters<typeof events.restore>[0],
      seed: Seed<W>,
    ) => events.restore(saved, seed.binding, members.emits),
    resume<const R extends Selection<W>>(
      seed: Seed<W>,
      describe: (d: TimedEdit<W>) => R,
    ) {
      return change<R>(describe, describe, undefined, seed);
    },
    edit,
    due(at: number) {
      if (stopped) return undefined;
      const next = timing?.pending.next?.tick;
      return graph.pending("interval")
        ? Math.min(at + 1, next ?? Infinity)
        : next;
    },
    advance(
      begin: () => number | undefined,
      progress: (count: number) => void,
      next: () => Interval,
    ) {
      const { record, emit, report } = events.recording();
      return report(run(begin, progress, { next, record, emit }));
    },
    observations,
    subscribe,
  };
}

export interface Submit<W extends symbol, Draft extends Edit<W>> {
  (describe: (draft: Draft) => undefined): Outcome<undefined>;
  <const R extends ReadonlyArray<Local<Lifetime<W>>>>(
    describe: (draft: Draft) => R,
  ): Outcome<Bindings<R>>;
}
function plain<W extends symbol>(scope: W) {
  const {
    world,
    observations,
    checkpoint,
    resume,
    resumeReaders,
    edit: submit,
  } = open(scope);
  const edit: Submit<W, Edit<W>> = submit;
  return {
    resume,
    resumeReaders,
    world: Object.assign(
      world,
      { edit, checkpoint },
      observations(
        () => ({}),
        () => ({}),
      ),
    ),
  };
}
export function createWorld<W extends symbol>(scope: W) {
  return plain(scope).world;
}
export function restore<
  Old extends symbol,
  W extends symbol,
  Timed extends boolean,
  E extends readonly Scalar[],
  const R extends Selection<W>,
>(
  ticket: Checkpoint<Old, Timed, E>,
  scope: W,
  version: string,
  declare: (d: Assembly<W, Timed>, pair: Pair<Old, W>) => R,
): Outcome<{
  world: Branch<W, Timed>;
  bindings: Bindings<R>;
  readers: Readers<E>;
  identity: (key: Identity<Old>) => Identity<W> | undefined;
}> {
  try {
    const state = saved(ticket, version);
    const { seed, pair, identity, participant } = assembly<Old, W>(state);
    const { world, resume, resumeReaders } = state.clock
      ? timed(scope, state.clock.step, state.clock)
      : plain(scope);
    const result = resume(seed, (d) =>
      pair((p) => declare(d as Assembly<W, Timed>, p)),
    );
    return result.accepted
      ? {
          ...result,
          result: {
            world: world as Branch<W, Timed>,
            bindings: result.result,
            readers: resumeReaders(state.readers, seed) as Readers<E>,
            identity,
          },
        }
      : { ...result, target: participant(result.target) };
  } catch (error) {
    if (error instanceof Unsupported) return error.outcome(0);
    return {
      accepted: false,
      cause: "provider refused",
      target: declare,
      error,
      revision: 0,
    };
  }
}
export type Assembly<
  W extends symbol,
  Timed extends boolean,
> = Timed extends true
  ? Omit<TimedEdit<W>, "withdraw" | "replace" | "set" | "patch" | "submit">
  : Additions<W>;
type Branch<W extends symbol, Timed extends boolean> = Timed extends true
  ? ReturnType<typeof createTimedWorld<W>>
  : ReturnType<typeof createWorld<W>>;
export function createTimedWorld<W extends symbol>(scope: W, step: Step) {
  return timed(scope, step).world;
}
function timed<W extends symbol>(scope: W, step: Step, saved?: ClockState) {
  const fixed = captureQuantity(step);
  const pending = schedule<W>();
  const {
    world,
    advance,
    due,
    edit,
    observations,
    subscribe,
    checkpoint,
    resume,
    resumeReaders,
  } = open<W, true>(scope, {
    snapshot: () => snapshot(),
    step: fixed,
    pending,
    tick: () => time.tick,
  });
  const { time, forecast, snapshot }: ReturnType<typeof clock> = clock(
    fixed,
    advance,
    due,
    saved,
  );
  return {
    resume,
    resumeReaders,
    world: Object.assign(
      world,
      { time, edit, subscribe, checkpoint } as const,
      observations(
        () => ({ tick: time.tick }) as const,
        (): TimedRequests<W> => ({
          scheduled: pending.inspect(),
          ...forecast(),
        }),
      ),
    ),
  };
}
