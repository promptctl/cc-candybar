import {
  initial,
  advance,
  elapsed,
  delayNs,
  type Tick,
  type Clock,
  type Playback,
} from "./clock.js";
import {
  Admission,
  Local,
  Reference,
  Query,
  type Inputs,
  type Timed,
  type TimedInputs,
  type Destination,
  type Bindings,
  type Connection,
  type Description,
  type Outcome,
  type Provider,
  type Rejection,
  type Target,
  type Uses,
} from "./binding.js";
import type { Operation } from "./description.js";
import {
  calculate,
  empty,
  replan,
  type Calculation,
  type Execution,
  type Dependency,
} from "./plan.js";
import { prepare, release } from "./resources.js";
import {
  arrangement,
  check,
  type Requirement,
  type Requirements,
} from "./requirements.js";

interface Cell {
  readonly read: () => unknown;
  readonly update: (input: unknown) => Cell;
}

interface Member {
  readonly cell: Cell;
  readonly capacity?: 1;
  readonly releases: Array<() => void>;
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

function reject(
  target: Rejection["target"],
  requirement: string,
  cause: string,
): Rejection {
  return { accepted: false, target, requirement, cause };
}

interface Addition {
  readonly local: Local;
  readonly providers: readonly Provider[];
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

function proposal<W extends symbol>(
  instance: symbol,
  members: ReadonlyMap<Admission, Member>,
  current: Requirements,
  execution: Execution,
) {
  const added = new Map<Admission, Addition>();
  const locals = new Map<Local, Admission>();
  const retired = new Set<Admission>();
  const changes = new Map<Admission, Member>();
  const inputs: Requirement[] = [];
  const calculations: Calculation[] = [];
  let computed: Execution | undefined;
  let failure: Rejection | undefined;
  let closed = false;

  function resolve(target: Target<W>): Admission | undefined {
    if (target instanceof Admission) return target;
    const ref = locals.get(target);
    if (!ref) failure = reject(target, "local binding", "different edit");
    return ref;
  }

  function touch(ref: Admission<W>) {
    if (closed) throw Error("edit is closed");
    const member = members.get(ref);
    if (!member) failure = Admission.rejection(ref, instance);
    else if (changes.has(ref) || retired.has(ref))
      failure = reject(ref, "one change per subject", "conflicting edits");
    else return member;
    return undefined;
  }

  function add<R extends Admission<W>>(ref: R, cell: Cell, options: Uses) {
    if (closed) throw Error("edit is closed");
    const key = new Local<R>(ref.id);
    locals.set(key, ref);
    added.set(ref, {
      local: key,
      providers: options.providers ?? [],
      member: { cell, capacity: options.capacity, releases: [] },
    });
    return key;
  }

  function install<Id extends symbol, T>(
    description: Description<Id, T>,
    options: Uses = {},
  ) {
    const { id, initial } = description;
    // [LAW:composability] A provider method keeps its receiver for later reads.
    const capture: Operation<T, T> =
      description.capture?.bind(description) ?? ((value) => value);
    return add(
      new Reference<W, Id, T>(instance, id),
      cell(initial, capture),
      options,
    );
  }

  function withdraw(target: Admission<W>) {
    if (touch(target)) retired.add(target);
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
    if (target)
      inputs.push({ connection, target, role: String(role), ...rule });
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

  function write(target: Admission, member: Member, value: unknown) {
    const cell = member.cell.update(value);
    const changed = cell !== member.cell;
    // An unchanged assignment still conflicts with a second assignment.
    changes.set(target, changed ? { ...member, cell } : member);
    return changed;
  }

  function compute() {
    computed = calculate(
      execution,
      (input) => {
        const member =
          (input.timing === "current" && changes.get(input.target)) ||
          members.get(input.target);
        if (!member) throw Error("unresolved calculation input");
        return member.cell.read();
      },
      (ref, value) => {
        const member = members.get(ref);
        if (!member) throw Error("unresolved calculation output");
        return write(ref, member, value);
      },
    );
    return {};
  }

  const draft = {
    install,
    withdraw,
    replace<Id extends symbol, T>(
      target: Admission<W>,
      description: Description<Id, T>,
      options?: Uses,
    ) {
      withdraw(target);
      return install(description, options);
    },
    set<Id extends symbol, T>(target: Reference<W, Id, T>, value: NoInfer<T>) {
      const member = touch(target);
      if (member) write(target, member, value);
    },
    derive<Id extends symbol, T, I extends object>(
      id: Id,
      output: Destination<W, T>,
      operation: Operation<I, NoInfer<T>>,
      sources: TimedInputs<W, NoInfer<I>>,
    ) {
      const ref = new Admission<W, Id, Id>(instance, id);
      const local = add(
        ref,
        cell(id, (v) => v),
        {},
      );
      const destination = endpoint(ref, "destination", output);
      if (!destination) return local;
      const dependencies: Dependency[] = [];
      for (const [key, input] of fields<Record<PropertyKey, Timed<W, unknown>>>(
        sources,
      )) {
        const target = endpoint(ref, key, input.target);
        if (!target) continue;
        dependencies.push({ key, target, timing: input.timing });
      }
      const length = shape(sources);
      calculations.push({
        ref,
        destination,
        inputs: dependencies,
        evaluate: (entries) => operation(assemble(length, entries) as I),
      });
      return local;
    },
    bind<Id extends symbol, I extends object, O>(
      id: Id,
      operation: Operation<I, O>,
      sources: Inputs<W, NoInfer<I>>,
    ) {
      const ref = new Query<W, Id, I, O>(instance, id, operation);
      const bound = endpoints(ref, sources);
      return add(
        ref,
        cell(bound, (value) => value),
        {},
      );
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
        return { claim: rule.claim, accepts: (read) => accepts(read()) };
      });
      const local = add(
        ref,
        cell(bound, (value) => value),
        options,
      );
      for (const role of required)
        failure = reject(local, String(role), "missing endpoint");
      return local;
    },
  };

  const lookup = (ref: Admission) =>
    retired.has(ref)
      ? undefined
      : (added.get(ref)?.member ?? changes.get(ref) ?? members.get(ref));

  const name = (ref: Admission) => added.get(ref)?.local ?? ref;

  function commit<R extends Record<PropertyKey, Local<Admission<W>>>>(
    request: R,
    publish: (
      result: Bindings<R>,
      requirements: Requirements,
      plan: Execution,
    ) => Outcome<Bindings<R>>,
  ): Outcome<Bindings<R>> {
    closed = true;
    const bindings = Object.fromEntries(
      fields(request).map(([key, local]) => [key, resolve(local)]),
    );
    if (failure) return failure;
    for (const [ref, member] of changes)
      if (member === members.get(ref)) changes.delete(ref);
    const next = arrangement(current, inputs, retired);
    const affected = new Set([
      ...changes.keys(),
      ...retired,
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
        (use) => changes.has(target) || added.has(use.connection),
      );
      if (problem) return problem;
    }
    const plan =
      computed ??
      replan(execution, calculations, retired, changes.keys(), name);
    if ("accepted" in plan) return plan;
    const refused = prepare(added.values());
    if (refused) return refused;
    return publish(bindings as Bindings<R>, next, plan);
  }

  return { draft, compute, commit, added, retired, changes };
}

export function createWorld<W extends symbol>(
  _scope: W,
  { stepNs = 10_000_000n } = {},
) {
  let clock = initial(stepNs);
  const instance = Symbol();
  const members = new Map<Admission, Member>();
  let requirements: Requirements = new Map();
  let execution = empty();
  let revision = 0;
  let state: "available" | "disposed" | "edit in progress" = "available";

  function accepted<T>(result: T, releaseError?: AggregateError): Outcome<T> {
    return { accepted: true, result, revision, releaseError };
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
    if (state !== "available") return reject("world", "available world", state);
    state = "edit in progress";
    try {
      return operation();
    } finally {
      state = "available";
    }
  }

  type Pending = ReturnType<typeof proposal<W>>;
  function transact<R extends Record<PropertyKey, Local<Admission<W>>>>(
    author: Operation<Pending, R>,
    at: Clock,
  ): Outcome<Bindings<R>> {
    const pending = proposal<W>(instance, members, requirements, execution);
    const request = author(pending);
    return pending.commit(request, (result, next, plan) => {
      clock = at;
      execution = plan;
      requirements = next;
      const old: Member[] = [];
      for (const ref of pending.retired) {
        const member = members.get(ref);
        if (member) old.push(member);
        members.delete(ref);
      }
      for (const [ref, member] of pending.changes) members.set(ref, member);
      for (const [ref, { member }] of pending.added) members.set(ref, member);
      revision++;
      return accepted(result, release(old));
    });
  }

  // [LAW:single-enforcer] Both hosts and headless runs use this publication
  // boundary. Refusing a proposal does not consume its step.
  function run(count: number, source: "direct" | "host"): Outcome<Clock> {
    while (count > 0) {
      if (!execution.due.size) {
        clock = advance(clock, count, source);
        break;
      }
      const result = transact((p) => p.compute(), advance(clock, 1, source));
      if (!result.accepted) return result;
      count--;
    }
    return accepted(clock);
  }

  function edit<R extends Record<PropertyKey, Local<Admission<W>>>>(
    author: Operation<Pending["draft"], R>,
  ) {
    return exclusive(() => transact((pending) => author(pending.draft), clock));
  }

  return {
    get revision() {
      return revision;
    },
    get size() {
      return members.size;
    },
    edit,
    get clock() {
      return clock;
    },
    compute(count = 1) {
      return exclusive(() => {
        if (clock.paused) return reject("world", "advancing clock", "paused");
        if (
          !Number.isSafeInteger(count) ||
          count < 0 ||
          !Number.isSafeInteger(count + clock.tick.value)
        )
          return reject("world", "whole steps", "invalid count");
        return run(count, "direct");
      });
    },
    elapse(ns: bigint, update: Playback = {}) {
      return exclusive(() => {
        const next = elapsed(clock, ns, update);
        if (!next)
          return reject(
            "world",
            "elapsed time and playback settings",
            "invalid clock input",
          );
        clock = next.clock;
        return run(next.count, "host");
      });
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
    evaluate<Id extends symbol, I extends object, O>(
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
      if (state !== "available")
        return reject("world", "available world", state);
      state = "disposed";
      const old = [...members.values()];
      members.clear();
      requirements = new Map();
      execution = empty();
      revision++;
      return accepted(undefined, release(old));
    },
  };
}
