import {
  Checkpoint,
  type Branch,
  type Selected,
  type Bindings as Restored,
} from "./checkpoint.js";
import {
  inspect,
  inspectWake,
  scheduled as describeRequest,
  recorder,
  type Inspection,
  type Trace,
  type Origin,
} from "./inspection.js";
import type { Appointment } from "./schedule.js";
import { captureNeeds, future, nextWork, type Input } from "./schedule.js";
import {
  observations,
  emissions,
  type Cursor,
  type Unread,
  type Sample,
  type Retirement,
} from "./observation.js";
import type { Events, Emission } from "./description.js";
import type { Reading } from "./binding.js";
import { transfers } from "./transfer.js";
import {
  initial,
  tick,
  steps,
  elapsed,
  delayNs,
  type Clock,
  type Playback,
} from "./clock.js";
import {
  identities,
  type Accounting,
  Admission,
  Receiving,
  type Recipient,
  Local,
  Reference,
  Query,
  type Inputs,
  type Timed,
  type TimedInputs,
  type Destination,
  type Destinations,
  type Participant,
  type Fault,
  type Bindings,
  type Connection,
  type Description,
  type Outcome,
  type Provider,
  type Rejection,
  type Target,
  type Uses,
} from "./binding.js";
import type {
  Operation,
  Need,
  Tick,
  Evolution,
  Interval,
  Boundary,
  Combine,
  Contribution,
  Quantity,
} from "./description.js";
import {
  ordered,
  empty,
  replan,
  resume,
  type Calculation,
  type Execution,
  type Dependency,
} from "./plan.js";
import { causeOf, prepare, release } from "./resources.js";
import {
  arrangement,
  rebind,
  check,
  type Requirement,
  type Requirements,
} from "./requirements.js";

interface Cell {
  readonly remap?: (ref: (old: Admission) => Admission) => Cell;
  readonly read: () => unknown;
  readonly update: (input: unknown) => Cell;
}

interface Definition {
  readonly providers: readonly Provider[];
  readonly cell: Cell;
  readonly computation?: Computation;
  readonly combine?: Combine<unknown, string>;
  readonly capacity?: 1;
}

interface Member extends Definition {
  readonly releases: Array<() => void>;
}

// [LAW:effects-at-boundaries] Captures can outlive the edit and its host.
// An identity capture must not close over a live proposal's acquisitions.
function identity<T>(value: T) {
  return value;
}

// [LAW:single-enforcer] The admission carries the type of the captured
// value. The provider supplies the same independent read to every consumer.
function cell<T>(input: T, capture: Operation<T, T>): Cell {
  function stored(value: T): Cell {
    return {
      read: () => capture(value),
      update(next) {
        const replacement = capture(next as T);
        return Object.is(value, replacement) ? this : stored(replacement);
      },
    };
  }
  return stored(capture(input));
}

function captured<Id extends symbol, T>(description: Description<Id, T>) {
  const capture: Operation<T, T> =
    description.capture?.bind(description) ?? identity;
  return cell(description.initial, capture);
}

// [LAW:types-are-the-program] Private history travels with the rule that
// interprets it. Graph ordering needs only bindings, never solver state.
type Computation =
  | { readonly derive: Operation<unknown, unknown> }
  | {
      readonly history: Cell;
      readonly continuation?: "exact";
      readonly needs: readonly Need[];
      readonly evolve: Evolution<unknown, unknown, readonly unknown[]>;
    };

// Accepted history and work travel as one replacement rule.
function perform(rule: Computation, input: object, interval: Interval) {
  if ("derive" in rule) {
    const { derive } = rule;
    return { kind: "derived" as const, output: [derive(input)] };
  }
  try {
    const result = rule.evolve(rule.history.read(), input, interval);
    if (result.kind !== "advance") return result;
    return {
      kind: "advance" as const,
      output: result.output,
      exchanges: result.exchanges,
      events: result.events,
      next: {
        ...rule,
        needs: captureNeeds(result.needs),
        history: rule.history.update(result.next),
      },
    };
  } catch (error) {
    return {
      kind: "fault" as const,
      cause: causeOf(error),
    };
  }
}

function reject(
  target: Rejection["target"],
  requirement: string,
  cause: string,
): Rejection {
  return { accepted: false, target, requirement, cause };
}

interface Addition {
  readonly local: Local;
  readonly member: Member;
}

// [LAW:single-enforcer] An author can declare roles with class getters.
// Compare the same visible keys in both directions, reading overrides once.
function keys(record: object): Set<string | symbol> {
  const names = new Set(Reflect.ownKeys(record));
  if (Array.isArray(record)) names.delete("length");
  for (
    let base = Reflect.getPrototypeOf(record);
    base && base !== Object.prototype && base !== Array.prototype;
    base = Reflect.getPrototypeOf(base)
  ) {
    for (const key of Reflect.ownKeys(base))
      if (key !== "constructor") names.add(key);
  }
  return names;
}

function fields<T extends object>(
  record: T,
): Array<readonly [string | symbol, T[keyof T]]> {
  // An optional binding may be explicitly absent. A bound reference
  // that reads as undefined is still present and retains its lifetime.
  return Array.from(
    keys(record),
    (name) => [name, record[name as keyof T]] as const,
  ).filter(([, binding]) => binding !== undefined);
}

// [LAW:composability] Resolve a tuple positionally and a record by name.
// Both the binding and its values keep the operation's input shape.
function shape(roles: object): number | undefined {
  return Array.isArray(roles) ? roles.length : undefined;
}

function assemble<T>(
  length: number | undefined,
  entries: Array<[PropertyKey, T]>,
) {
  const fields = Object.fromEntries(entries);
  return length !== undefined
    ? Object.assign(new Array<T>(length), fields)
    : fields;
}

// [LAW:one-way-deps] Only a binding contains live addresses. Preserve
// tuple and named roles when moving it to another world.
function links(roles: object): Cell {
  return {
    ...cell(roles, identity),
    remap(ref) {
      const bindings = fields(roles as Record<PropertyKey, Admission>).map(
        ([key, target]): [PropertyKey, Admission] => [key, ref(target)],
      );
      return links(Object.freeze(assemble(shape(roles), bindings)));
    },
  };
}

// [LAW:types-are-the-program] A step supplies its resulting work and time
// together. An edit leaves pending work in place.
interface Change<R> {
  readonly request: R;
  readonly origin?: Origin;
  readonly step?: {
    readonly at: Clock;
    readonly kind: Interval["kind"];
    readonly evaluated: ReadonlySet<Calculation>;
  };
}

function proposal<W extends symbol>(
  instance: symbol,
  members: ReadonlyMap<Admission, Member>,
  current: Requirements,
  execution: Execution,
  clock: Clock,
  revision: number,
  tracing: boolean,
) {
  const added = new Map<Admission, Addition>();
  const locals = new Map<Local, Admission>();
  const retired = new Map<Admission, string>();
  let facts: ReturnType<typeof emissions> | undefined;
  const changes = new Map<Admission, Member>();
  const inputs: Requirement[] = [];
  const calculations: Calculation[] = [];
  const record = tracing ? recorder() : undefined;
  const scheduled: Input[] = [];
  const name = (ref: Admission) => added.get(ref)?.local ?? ref;
  const movements = transfers(name);
  let failure: Rejection | undefined;
  let closed = false;

  function resolve(target: Target<W>): Admission | undefined {
    if (target instanceof Admission) return target;
    const ref = locals.get(target);
    if (!ref) failure = reject(target, "local binding", "different edit");
    return ref;
  }

  function unmodified(ref: Admission) {
    const member = added.get(ref)?.member ?? members.get(ref);
    if (!member) return Admission.rejection(ref, instance);
    if (changes.has(ref) || retired.has(ref))
      return reject(name(ref), "one change per subject", "conflicting edits");
    return member;
  }
  function touch(ref: Admission<W>) {
    if (closed) throw Error("edit is closed");
    const member = unmodified(ref);
    if (!("accepted" in member)) return member;
    failure = member;
    return undefined;
  }

  function add<R extends Admission<W>>(
    ref: R,
    cell: Cell,
    options: Uses,
    role?: { computation: Computation } | { combine: Combine<unknown, string> },
  ) {
    if (closed) throw Error("edit is closed");
    const key = new Local<R>(ref.id);
    locals.set(key, ref);
    added.set(ref, {
      local: key,
      member: {
        providers: [...(options.providers ?? [])],
        cell,
        ...role,
        capacity: options.capacity,
        releases: [],
      },
    });
    return key;
  }

  function install<Id extends symbol, T>(
    description: Description<Id, T>,
    options: Uses = {},
  ) {
    return add(
      new Reference<W, Id, T>(instance, description.id),
      captured(description),
      options,
    );
  }

  function withdraw(target: Admission<W>, cause = "withdrawn") {
    if (touch(target)) retired.set(target, cause);
  }

  // [LAW:single-enforcer] Every live binding depends on the lifetime
  // of each input and destination, independent of how it reads them.
  function endpoint(
    connection: Admission<W>,
    role: PropertyKey,
    input: Target<W>,
    rule?: Pick<Requirement, "claim" | "accepts">,
  ) {
    const target = resolve(input);
    if (target) inputs.push({ connection, target, role, ...rule });
    return target;
  }

  function endpoints<R extends Record<PropertyKey, Target<W>>>(
    connection: Admission<W>,
    roles: R,
    rule?: (
      key: string | symbol,
      input: Target<W>,
    ) => Pick<Requirement, "accepts" | "claim">,
  ) {
    const bound: Array<[PropertyKey, Admission]> = [];
    for (const [key, input] of fields(roles)) {
      const target = endpoint(connection, key, input, rule?.(key, input));
      if (target) bound.push([key, target]);
    }
    return Object.freeze(assemble(shape(roles), bound)) as Bindings<R>;
  }

  function write(
    target: Admission,
    member: Member,
    value: unknown,
    source: Admission | "input" | "contribution",
  ) {
    const cell = member.cell.update(value);
    const changed = cell !== member.cell;
    // An unchanged assignment still conflicts with a second assignment.
    const updated = changed ? { ...member, cell } : member;
    const addition = added.get(target);
    if (addition) added.set(target, { ...addition, member: updated });
    else changes.set(target, updated);
    if (changed) record?.write(target, cell.read, source);
    return cell;
  }

  function needs(item: Calculation) {
    const rule = lookup(item.ref)?.computation;
    return rule && "needs" in rule ? rule.needs : undefined;
  }

  function compute(
    at: Clock,
    deadline?: Extract<Appointment<Calculation>, { kind: "deadline" }>,
  ) {
    const interval = Object.freeze({
      from: clock.tick,
      to: at.tick,
      kind: deadline ? ("deadline" as const) : ("interval" as const),
      stepNs: deadline ? 0n : at.stepNs,
    });
    const evaluated = new Set<Calculation>();
    const changed = (ref: Admission) =>
      lookup(ref)?.cell !== members.get(ref)?.cell;
    for (const { item, reasons } of deadline
      ? [
          {
            item: deadline.item,
            reasons: [
              Object.freeze({
                kind: "deadline" as const,
                cause: deadline.cause,
              }),
            ],
          },
        ]
      : ordered(execution, needs, changed)) {
      evaluated.add(item);
      const member = members.get(item.ref)!;
      const evaluation = record?.evaluation(item.ref, reasons);
      const entries = item.inputs.map((input): [PropertyKey, unknown] => {
        const source =
          input.timing === "current"
            ? lookup(input.target)
            : members.get(input.target);
        evaluation?.input(input, source!.cell.read);
        return [input.key, source!.cell.read()];
      });
      const result = perform(
        member.computation!,
        assemble(item.length, entries),
        interval,
      );
      if (result.kind === "refuse" || result.kind === "fault") {
        const refused = reject(item.ref, "evolution", result.cause);
        if (result.kind === "refuse") return refused;
        return {
          ...refused,
          fault: Object.freeze({
            participant: item.ref,
            cause: result.cause,
            tick: clock.tick,
            revision,
          }),
        };
      }
      if (result.output.length !== item.destinations.length)
        return reject(item.ref, "complete result", "wrong output count");
      if (result.kind === "advance") {
        if (result.exchanges) {
          const issue = movements.solved(item, interval, result.exchanges);
          if (issue) return issue;
        }
        for (const { event, offsetNs } of result.events ?? []) {
          if (offsetNs < 0n || offsetNs > interval.stepNs)
            return reject(item.ref, "physical instant", "outside interval");
          failure ??= (facts ??= emissions()).emit(item.ref, event, offsetNs);
        }
        changes.set(item.ref, { ...member, computation: result.next });
      }
      for (const [index, target] of item.destinations.entries()) {
        const output = write(
          target,
          members.get(target)!,
          result.output[index],
          item.ref,
        );
        evaluation?.output(target, output.read);
      }
    }
    return {
      request: {},
      origin: deadline
        ? describeRequest(deadline)
        : { kind: "interval" as const },
      step: { at, evaluated, kind: interval.kind },
    };
  }

  function calculation<Id extends symbol>(
    id: Id,
    outputs: ReadonlyArray<Target<W>>,
    sources: Record<PropertyKey, Timed<W, unknown>>,
    computation: Computation,
    options: Uses = {},
  ) {
    const ref = new Admission<W, Id, Id>(instance, id);
    const local = add(ref, cell(id, identity), options, { computation });
    const destinations: Admission[] = [];
    for (const [index, output] of outputs.entries()) {
      const target = endpoint(ref, "destination " + index, output);
      if (target) destinations.push(target);
    }
    const dependencies: Dependency[] = [];
    for (const [key, input] of fields(sources)) {
      const target = endpoint(ref, key, input.target);
      if (target) dependencies.push({ key, target, timing: input.timing });
    }
    calculations.push({
      ref,
      destinations,
      inputs: dependencies,
      length: shape(sources),
    });
    return local;
  }

  function distribute(): Rejection | undefined {
    const ready = [];
    for (const [ref, batch] of movements.batches()) {
      const member = unmodified(ref);
      if ("accepted" in member) return member;
      if (!member.combine)
        return reject(name(ref), "contribution receiver", "missing receiver");
      ready.push({ ref, member, batch, combine: member.combine });
    }
    for (const { ref, member, batch, combine } of ready) {
      const result = combine(
        member.cell.read(),
        Object.freeze(batch),
        clock.tick,
      );
      if (result.kind === "refuse")
        return reject(name(ref), "contribution", result.cause);
      if (result.kind === "retire") {
        if (added.has(ref))
          return reject(name(ref), "live donor", "retired during installation");
        retired.set(ref, result.cause);
        movements.retire(ref, result.cause);
      } else write(ref, member, result.value, "contribution");
    }
    return undefined;
  }

  function enqueue<Id extends symbol>(
    id: Id,
    at: Tick,
    target: Target<W>,
    cause: string,
    command: { kind: "set"; value: unknown } | { kind: "withdraw" },
  ) {
    const owner = new Admission<W, Id, Id>(instance, id);
    const local = add(owner, cell(id, identity), {});
    const ref = resolve(target);
    if (!ref) return local;
    const subject = lookup(ref);
    if (!subject) failure = Admission.rejection(ref, instance);
    else {
      failure ??= future(local, at, clock.tick);
      const base = { owner, target: ref, tick: tick(at.value), cause };
      scheduled.push(
        command.kind === "set"
          ? {
              ...base,
              kind: "set",
              value: subject.cell.update(command.value).read(),
            }
          : { ...base, kind: "withdraw" },
      );
    }
    return local;
  }

  function execute(input: Input) {
    const member = unmodified(input.target);
    if ("accepted" in member) return member;
    if (input.kind === "withdraw") retired.set(input.target, input.cause);
    else write(input.target, member, input.value, "input");
    retired.set(input.owner, "dispatched");
    return { request: {}, origin: describeRequest(input) };
  }

  const draft = {
    install,
    setAt<Id extends symbol, T>(
      id: Id,
      at: Tick,
      target: Destination<W, T>,
      value: NoInfer<T>,
      cause: string,
    ) {
      return enqueue(id, at, target, cause, { kind: "set", value });
    },
    withdrawAt<Id extends symbol>(
      id: Id,
      at: Tick,
      target: Target<W>,
      cause: string,
    ) {
      return enqueue(id, at, target, cause, { kind: "withdraw" });
    },
    receiver<Id extends symbol, T, U extends string>(
      description: Description<Id, T>,
      combine: Combine<NoInfer<T>, U>,
      options: Uses = {},
    ) {
      return add(
        new Receiving<W, Id, T, U>(instance, description.id),
        captured(description),
        options,
        { combine: combine as Combine<unknown, string> },
      );
    },
    transfer<U extends string>(
      input: Contribution<Quantity<U>>,
      from: Recipient<W, NoInfer<U>>,
      to: Recipient<W, NoInfer<U>>,
    ) {
      if (closed) throw Error("edit is closed");
      const a = resolve(from),
        b = resolve(to);
      if (a && b) failure ??= movements.transfer(a, b, input.amount);
    },
    external<U extends string>(
      input: Contribution<Quantity<U>>,
      target: Recipient<W, NoInfer<U>>,
      boundary: Boundary,
    ) {
      if (closed) throw Error("edit is closed");
      const ref = resolve(target);
      if (ref) movements.external(ref, input.amount, boundary);
    },
    withdraw,
    emit(producer: Target<W>, event: Emission) {
      if (closed) throw Error("edit is closed");
      const ref = resolve(producer);
      if (!ref) return;
      if (!members.has(ref) && !added.has(ref))
        failure = Admission.rejection(ref, instance);
      else failure ??= (facts ??= emissions()).emit(ref, event, 0n);
    },
    replace<Id extends symbol, T>(
      target: Admission<W>,
      description: Description<Id, T>,
      options?: Uses,
    ) {
      withdraw(target, "replaced");
      return install(description, options);
    },
    set<Id extends symbol, T>(target: Reference<W, Id, T>, value: NoInfer<T>) {
      const member = touch(target);
      if (member) write(target, member, value, "input");
    },
    derive<Id extends symbol, T, I extends object>(
      id: Id,
      output: Destination<W, T>,
      operation: Operation<I, NoInfer<T>>,
      sources: NoInfer<TimedInputs<W, I>>,
    ) {
      return calculation(id, [output], sources, {
        derive: operation as Operation<unknown, unknown>,
      });
    },
    evolve<
      Id extends symbol,
      S,
      I extends object,
      O extends readonly [unknown, ...unknown[]],
    >(
      participant: Participant<Id, S, I, O>,
      sources: NoInfer<TimedInputs<W, I>>,
      outputs: Destinations<W, NoInfer<O>>,
      options: Uses = {},
    ) {
      return calculation(
        participant.id,
        outputs,
        sources,
        {
          history: captured(participant),
          continuation: participant.continuation,
          needs: captureNeeds(participant.initialNeeds),
          evolve: participant.evolution.bind(participant) as Evolution<
            unknown,
            unknown,
            readonly unknown[]
          >,
        },
        options,
      );
    },
    bind<Id extends symbol, I extends object, O>(
      id: Id,
      operation: Operation<I, O>,
      sources: NoInfer<Inputs<W, I>>,
    ) {
      const ref = new Query<W, Id, I, O>(instance, id, operation);
      const bound = endpoints(ref, sources);
      return add(ref, links(bound), {});
    },
    connect<Id extends symbol, Roles extends Record<PropertyKey, Target<W>>>(
      link: Connection<Id, Roles>,
      options: Uses = {},
    ) {
      const ref = new Admission<W, Id, Bindings<Roles>>(instance, link.id);
      const required = keys(link.requirements);
      const bound = endpoints(ref, link.endpoints, (key, input) => {
        const rule = link.requirements[key];
        if (!required.delete(key) || !rule) {
          failure = reject(input, String(key), "missing requirement");
          return {};
        }
        const accepts = rule.accepts.bind(rule) as Operation<unknown, boolean>;
        return { claim: rule.claim, accepts };
      });
      const local = add(ref, links(bound), options);
      for (const role of required)
        failure = reject(local, String(role), "missing endpoint");
      return local;
    },
  };

  const lookup = (ref: Admission) =>
    retired.has(ref)
      ? undefined
      : (added.get(ref)?.member ?? changes.get(ref) ?? members.get(ref));

  function commit<R extends Record<PropertyKey, Local<Admission<W>>>>(
    change: Change<R>,
    publish: (
      result: Bindings<R>,
      requirements: Requirements,
      plan: Execution,
      values: ReadonlySet<Admission>,
    ) => Outcome<Bindings<R>>,
  ): Outcome<Bindings<R>> {
    closed = true;
    const bindings = Object.fromEntries(
      fields(change.request).map(([key, local]) => [key, resolve(local)]),
    );
    if (failure) return failure;
    if (!change.step) {
      const refusedBatch = distribute();
      if (refusedBatch) return refusedBatch;
    }
    // Private solver history can change without changing any reading.
    const values = new Set<Admission>();
    for (const [ref, member] of changes) {
      const previous = members.get(ref);
      if (member === previous) changes.delete(ref);
      else if (member.cell !== previous?.cell) values.add(ref);
    }
    execution.agenda.cancelRetired(retired);
    const next = arrangement(current, inputs, retired);
    const affected = new Set([
      ...values,
      ...retired.keys(),
      ...inputs.map((use) => use.target),
    ]);
    for (const target of affected) {
      const group = next.get(target);
      if (!group) continue;
      const member = lookup(target);
      const problem = check(
        group,
        member && {
          capacity: member.capacity,
          read: member.cell.read,
        },
        name,
        (use) => values.has(target) || added.has(use.connection),
      );
      if (problem) return problem;
    }
    for (const input of scheduled)
      if (retired.has(input.target))
        return reject(
          name(input.owner),
          "scheduled target",
          "retired during submission",
        );
    const plan = replan(execution, name, needs, {
      added: calculations,
      retired,
      changes: values,
      scheduled,
      now: change.step?.at.tick ?? clock.tick,
      step: change.step,
    });
    if ("accepted" in plan) return plan;
    const refused = prepare(added.values());
    if (refused) return refused;
    return publish(bindings as Bindings<R>, next, plan, values);
  }

  return {
    draft,
    record,
    compute,
    execute,
    commit,
    added,
    retired,
    changes,
    movements,
    get facts() {
      return facts;
    },
  };
}

interface State<M extends Definition> {
  readonly clock: Clock;
  readonly members: Map<Admission, M>;
  readonly requirements: Requirements;
  readonly execution: Execution;
  readonly revision: number;
}

export function createWorld<W extends symbol>(
  scope: W,
  { stepNs = 10_000_000n } = {},
) {
  return live(scope, Symbol(), {
    clock: initial(stepNs),
    members: new Map(),
    requirements: new Map(),
    execution: empty(),
    revision: 0,
  }).world;
}

function live<W extends symbol>(
  _scope: W,
  instance: symbol,
  { clock, members, requirements, execution, revision }: State<Member>,
) {
  const delivery = observations(() => execution.agenda.hasInputAt(clock.tick));
  let state: "available" | "disposed" | "edit in progress" | Fault =
    "available";

  function accepted<T>(
    result: T,
    releaseError?: AggregateError,
    accounting: readonly Accounting[] = [],
  ): Extract<Outcome<T>, { accepted: true }> {
    return {
      accepted: true,
      result,
      revision,
      tick: clock.tick,
      releaseError,
      accounting,
    };
  }

  // [LAW:single-enforcer] Queries and external readers resolve the same
  // typed admission through the current accepted membership.
  function read<T>(target: Admission<W, symbol, T>): Outcome<T> {
    const member = members.get(target);
    return member
      ? accepted(member.cell.read() as T)
      : Admission.rejection(target, instance);
  }

  function exclusive<T>(operation: () => Outcome<T>): Outcome<T> {
    if (typeof state === "object")
      return {
        ...reject(state.participant, "functioning solver", state.cause),
        fault: state,
      };
    if (state !== "available") return reject("world", "available world", state);
    state = "edit in progress";
    try {
      const result = operation();
      if (!result.accepted && result.fault) state = result.fault;
      return delivery.reported(result);
    } finally {
      if (state === "edit in progress") state = "available";
    }
  }

  type Pending = ReturnType<typeof proposal<W>>;
  function transact<R extends Record<PropertyKey, Local<Admission<W>>>>(
    author: Operation<
      Pick<Pending, "draft" | "compute" | "execute">,
      Change<R> | Rejection
    >,
  ): Outcome<Bindings<R>> {
    const pending = proposal<W>(
      instance,
      members,
      requirements,
      execution,
      clock,
      revision,
      delivery.tracing,
    );
    const change = author(pending);
    if ("accepted" in change) return change;
    return pending.commit(change, (result, next, plan, values) => {
      if (change.step) clock = change.step.at;
      execution = plan;
      requirements = next;
      const old: Member[] = [];
      for (const ref of pending.retired.keys()) {
        const member = members.get(ref);
        if (member) old.push(member);
        members.delete(ref);
      }
      for (const [ref, member] of pending.changes) members.set(ref, member);
      for (const [ref, { member }] of pending.added) members.set(ref, member);
      revision++;
      const at = { revision, tick: clock.tick };
      const outcome = accepted(
        result,
        release(old),
        pending.movements.publish(revision, clock.tick),
      );
      const trace = pending.record?.publish(
        change.origin ?? { kind: "edit" },
        pending.added.keys(),
        outcome.accounting,
      );
      delivery.publish(at, values, pending.facts, pending.retired, trace);
      return outcome;
    });
  }

  function wake() {
    if (clock.paused || typeof state === "object" || state === "disposed")
      return undefined;
    const work = nextWork(clock.tick, execution);
    if (!work) return undefined;
    return Object.freeze({
      tick: work.tick,
      delayNs: delayNs(clock, work.tick)!,
    });
  }

  function run(span: ReturnType<typeof steps>): Outcome<Clock> {
    if (!span)
      return reject(
        "world",
        "available simulation interval",
        "invalid clock input",
      );
    const accounting: Accounting[] = [];
    const released: unknown[] = [];
    clock = span.start;
    function record(result: Outcome<unknown>) {
      if (result.releaseError) released.push(...result.releaseError.errors);
      if (!result.accepted) return result;
      for (const fact of result.accounting) accounting.push(fact);
      return undefined;
    }
    function failures() {
      return released.length
        ? new AggregateError(released, "provider release failed")
        : undefined;
    }
    // [LAW:no-ambient-temporal-coupling] Finish each arriving interval and
    // its earlier submissions before responses, then consult live work again.
    while (
      clock.tick.value < span.end ||
      execution.agenda.first?.tick.value === clock.tick.value
    ) {
      const work = nextWork(clock.tick, execution);
      if (!work || work.tick.value > span.end) {
        clock = span.at(span.end);
        break;
      }
      if (work.kind !== "interval" && work.tick.value > clock.tick.value)
        clock = span.at(work.tick.value);
      const failure = record(
        transact((p) => {
          if (work.kind === "interval")
            return p.compute(span.at(work.tick.value));
          if (work.kind === "deadline") return p.compute(clock, work);
          return p.execute(work);
        }),
      );
      if (failure) return { ...failure, accounting, releaseError: failures() };
    }
    return accepted(clock, failures(), accounting);
  }

  function apply<R extends Record<PropertyKey, Local<Admission<W>>>>(
    author: Operation<Pending["draft"], R>,
    origin?: Origin,
  ) {
    return transact((p) => ({ request: author(p.draft), origin }));
  }

  function edit<R extends Record<PropertyKey, Local<Admission<W>>>>(
    author: Operation<Pending["draft"], R>,
  ) {
    return exclusive(() => apply(author));
  }

  function evaluate<Id extends symbol, I extends object, O>(
    query: Query<W, Id, I, O>,
  ): Outcome<O> {
    const roles = read(query);
    if (!roles.accepted) return roles;
    const values: Array<[PropertyKey, unknown]> = [];
    for (const [key, ref] of fields(roles.result)) {
      const input = read(ref);
      if (!input.accepted) return input;
      values.push([key, input.result]);
    }
    const { operation } = query;
    return accepted(operation(assemble(shape(roles.result), values) as I));
  }

  function watch<
    const R extends readonly [Admission<W>, ...Array<Admission<W>>],
  >(
    subjects: R,
    listener: (
      sample: Sample<{ readonly [K in keyof R]: Reading<R[K]> }> | Retirement,
    ) => void,
  ): Outcome<() => void> {
    return exclusive(() => {
      const refs = [...subjects];
      for (const ref of refs)
        if (!members.has(ref)) return Admission.rejection(ref, instance);
      const sample = (
        at: { revision: number; tick: Tick },
        end?: Retirement,
      ) => {
        listener(
          end ?? {
            ...at,
            kind: "value",
            value: refs.map((ref) => members.get(ref)!.cell.read()) as {
              readonly [K in keyof R]: Reading<R[K]>;
            },
          },
        );
      };
      const initial = accepted(undefined);
      const stop = delivery.watch(refs, sample, { revision, tick: clock.tick });
      return { ...initial, result: stop };
    });
  }

  function occurrences<T>(
    events: Events<T>,
    order: readonly [Admission<W>, ...Array<Admission<W>>],
  ): Outcome<Cursor<T>> {
    return exclusive(() => {
      const refs = [...order];
      for (const ref of refs)
        if (!members.has(ref)) return Admission.rejection(ref, instance);
      const cursor = delivery.cursor(events, refs);
      return "accepted" in cursor ? cursor : accepted(cursor);
    });
  }

  function checkpoint<S extends Selected<W, S>>(
    guarantee: "exact",
    selected: S,
  ): Outcome<Checkpoint<S>> {
    return exclusive(() => {
      if (delivery.pending)
        return reject("world", guarantee, "pending controller response");
      const snapshot = new Map<Admission, Definition>();
      for (const [ref, { releases, ...member }] of members) {
        const rule = member.computation;
        if (rule && "evolve" in rule && rule.continuation !== guarantee)
          return reject(
            ref,
            guarantee,
            "participant does not support exact continuation",
          );
        const missing = member.providers.find(
          (provider) => provider.continuation !== guarantee,
        );
        if (missing)
          return reject(
            ref,
            guarantee,
            "provider lacks exact continuation: " + missing.name,
          );
        snapshot.set(ref, member);
      }
      const handles: Array<[PropertyKey, Admission | Unread]> = [];
      const saveReader = delivery.saveReaders();
      for (const [key, binding] of fields(selected)) {
        if (binding instanceof Admission) {
          if (!members.has(binding))
            return Admission.rejection(binding, instance);
          handles.push([key, binding]);
        } else {
          const cursor = saveReader(binding);
          if (!cursor)
            return reject("world", guarantee, "unknown or withdrawn cursor");
          handles.push([key, cursor]);
        }
      }
      return accepted(
        save<S>(
          { clock, members: snapshot, requirements, execution, revision },
          handles,
        ),
      );
    });
  }

  const world = {
    checkpoint,
    get fault() {
      return typeof state === "object" ? state : undefined;
    },
    get revision() {
      return revision;
    },
    get size() {
      return members.size;
    },
    edit,
    get wake() {
      return wake();
    },
    get clock() {
      return clock;
    },
    compute(count = 1) {
      return exclusive(() => run(steps(clock, count)));
    },
    elapse(ns: bigint, update: Playback = {}) {
      return exclusive(() => run(elapsed(clock, ns, update)));
    },
    delayNs(target: Tick) {
      return delayNs(clock, target);
    },
    install<Id extends symbol, T>(
      description: Description<Id, T>,
      options?: Uses,
    ) {
      const change = edit((d) => ({ ref: d.install(description, options) }));
      return change.accepted
        ? { ...change, result: change.result.ref }
        : change;
    },
    read,
    evaluate,
    observer: Object.freeze({
      read,
      evaluate,
      watch,
      occurrences,
      trace(listener: (trace: Trace) => void) {
        return exclusive(() => accepted(delivery.trace(listener)));
      },
      inspect(): Inspection {
        return {
          clock,
          revision,
          members: [...members.keys()],
          disposed: state === "disposed",
          fault: typeof state === "object" ? state : undefined,
          ...inspectWake(wake),
          ...inspect(execution, requirements, (item) => {
            const rule = members.get(item.ref)?.computation;
            return rule && "needs" in rule ? rule.needs : undefined;
          }),
        };
      },
    }),
    respond<R extends Record<PropertyKey, Local<Admission<W>>>>(
      author: Operation<Pending["draft"], R>,
    ): Promise<Outcome<Bindings<R>>> {
      if (state === "disposed")
        return Promise.resolve(reject("world", "available world", state));
      const origin = { kind: "response" as const, revision };
      return delivery.respond(() => apply(author, origin));
    },
    set<Id extends symbol, T>(target: Reference<W, Id, T>, value: NoInfer<T>) {
      const change = edit((d) => {
        d.set(target, value);
        return {};
      });
      return change.accepted ? { ...change, result: target } : change;
    },
    replace<Id extends symbol, T>(
      target: Admission<W>,
      description: Description<Id, T>,
      options?: Uses,
    ) {
      const change = edit((d) => ({
        ref: d.replace(target, description, options),
      }));
      return change.accepted
        ? { ...change, result: change.result.ref }
        : change;
    },
    withdraw(target: Admission<W>) {
      const change = edit((d) => {
        d.withdraw(target);
        return {};
      });
      return change.accepted ? { ...change, result: undefined } : change;
    },
    dispose() {
      if (typeof state === "string" && state !== "available")
        return reject("world", "available world", state);
      state = "disposed";
      delivery.drain(reject("world", "available world", state));
      const old = [...members.values()];
      const retired = new Map(
        [...members.keys()].map((ref) => [ref, "disposed"]),
      );
      members.clear();
      requirements = new Map();
      execution = empty();
      revision++;
      delivery.publish(
        { revision, tick: clock.tick },
        [],
        undefined,
        retired,
        delivery.tracing ? recorder().publish({ kind: "dispose" }) : undefined,
      );
      return delivery.reported(accepted(undefined, release(old)));
    },
  };
  return { world, delivery };
}

// [LAW:effects-at-boundaries] The checkpoint closes over accepted data,
// never the running world, host subscriptions or resource releases.
function save<S>(
  state: State<Definition>,
  handles: Array<[PropertyKey, Admission | Unread]>,
): Checkpoint<S> {
  function restore<W extends symbol>(scope: W): Outcome<Branch<W, S>> {
    const instance = Symbol();
    const ref = identities(instance);
    const members = new Map<Admission, Member>();
    for (const [prior, member] of state.members) {
      const cell = member.cell.remap?.(ref) ?? member.cell;
      members.set(ref(prior), { ...member, cell, releases: [] });
    }
    const { clock, revision } = state;
    const execution = resume(state.execution, ref);
    if ("accepted" in execution) return execution;
    const requirements = rebind(state.requirements, ref);
    const { world, delivery } = live(scope, instance, {
      clock,
      revision,
      members,
      execution,
      requirements,
    });
    const reader = delivery.restoreReaders(ref);
    const bindings = Object.fromEntries(
      handles.map(([key, handle]) => [
        key,
        handle instanceof Admission ? ref(handle) : reader(handle),
      ]),
    ) as Restored<S, W>;
    const issue = prepare(
      Array.from(state.members.keys(), (local) => ({
        local,
        member: members.get(ref(local))!,
      })),
    );
    if (issue) return issue;
    return {
      accepted: true,
      result: { world, bindings },
      accounting: [],
      revision,
      tick: clock.tick,
    };
  }
  return new Checkpoint<S>(restore);
}
