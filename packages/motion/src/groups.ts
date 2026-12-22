import {
  MotionError,
  failure,
  runAll,
  type Reading,
  type Stop,
} from "./contract.js";
import { connect, type Stream } from "./events.js";
import {
  resolve,
  type Claims,
  type Installation,
  type Replacement,
  type Rule,
  type Setup,
} from "./rules.js";
import {
  admit,
  requireImpulse,
  type Impulse,
  type LiveSetting,
} from "./values.js";

interface Host<K> {
  apply(next: Claims<K>): boolean;
  wake(): void;
  fault(input: object, error: MotionError): void;
  deliver(source: Stream<Impulse>, keys: readonly K[], impulse: Impulse): Stop;
}

type Source = Reading<unknown>;
interface Selector<K> {
  readonly source: Source;
  choose(value: unknown): ReadonlyArray<Rule<K>>;
}
type Group<K> = Installation | Selector<K>;

export interface Roster<K> {
  // [LAW:no-ambient-temporal-coupling] Replacements share the same live
  // subscriptions and samples until the next accepted live change.
  readonly bindings: symbol;
  readonly installed: ReadonlyMap<Group<K>, ReadonlyArray<Rule<K>>>;
  readonly claims: ReturnType<typeof resolve<K>>;
}

interface Groups<K> extends Setup<K> {
  current(): Roster<K>;
  prepare(base: Roster<K>, changes: ReadonlyArray<Replacement<K>>): Roster<K>;
  adopt(next: Roster<K>): void;
  dispose(): void;
}

// Each schema can give the same reading a different unit and domain.
class Sample {
  private readonly checked = new Map<object, number>();

  constructor(readonly value: unknown) {}

  setting<T extends number>(input: LiveSetting<T>, path: string): T {
    const { schema } = input;
    // [LAW:parse-dont-validate] A cache entry is a result from the exact
    // schema used as its key. It lasts for just this accepted sample.
    const cached = this.checked.get(schema);
    if (cached !== undefined) return cached as T;
    const value = admit(schema, this.value, path);
    this.checked.set(schema, value);
    return value;
  }
}

interface Subscription {
  readonly stop: Stop;
  readonly sample: Sample;
}

// [LAW:single-enforcer] Resolve all owners together. A selector still
// consumes its reading even when its current choice contributes no rules.
function roster<K>(
  installed: Roster<K>["installed"],
  take: (source: Source) => Sample,
  bindings = Symbol("motion bindings"),
): Roster<K> {
  for (const group of installed.keys())
    if (typeof group !== "function") take(group.source);
  const claims = resolve(installed.values(), (input, path) =>
    typeof input === "number" ? input : take(input.source).setting(input, path),
  );
  return { installed, claims, bindings };
}

// [LAW:decomposition] A group owns its choice of rules. The world owns
// one subscription and one accepted sample per reading, across all groups.
export function groups<K>(host: Host<K>): Groups<K> {
  let readings = new Map<Source, Subscription>();
  const empty = roster<K>(new Map(), accepted);
  let active = empty;
  // A selector can install a second group on its own reading before
  // either group commits. They share the first subscription and sample.
  const staged = new Map<Source, ReturnType<typeof watch>>();
  const connected = new Map<Stream<Impulse>, Stop>();
  let closed = false;

  function open() {
    if (closed) throw new MotionError("Motion world is disposed");
  }

  function deliver(source: Stream<Impulse>, value: Impulse) {
    const keys = active.claims.kicks.get(source)!;
    try {
      requireImpulse(value, `${keys.join(",")}.kick`);
    } catch (cause) {
      const error = failure("Cannot deliver motion input", cause);
      return () => host.fault(source, error);
    }
    return host.deliver(source, keys, value);
  }

  function refreshStreams() {
    const { kicks } = active.claims;
    for (const [source, stop] of connected) {
      if (kicks.has(source)) continue;
      connected.delete(source);
      stop();
    }
    for (const source of kicks.keys()) {
      if (!connected.has(source))
        connected.set(
          source,
          source[connect]((value) => deliver(source, value)),
        );
    }
  }

  function watch(source: Source) {
    let revision = 0;
    const notify = () => {
      const attempt = ++revision;
      if (readings.get(source)?.stop !== stop) return;
      const current = () =>
        revision === attempt && readings.get(source)?.stop === stop;
      try {
        const value = source.get();
        if (current()) publish({ source, sample: new Sample(value), current });
      } catch (cause) {
        host.fault(source, failure("Cannot change motion rules", cause));
      }
    };
    // [LAW:single-enforcer] A subscription can notify during registration.
    // The installer takes the initial sample after subscribe returns.
    function stop() {
      release();
    }
    const release = source.subscribe(notify);
    const initial = revision;
    try {
      open();
      return {
        stop,
        sample: new Sample(source.get()),
        current: () => revision === initial,
      };
    } catch (cause) {
      stop();
      throw cause;
    }
  }

  type Addition =
    | { add: Installation<K>; rules: ReadonlyArray<Rule<K>> }
    | { add: Selector<K> };
  type Change =
    | Addition
    | { remove: Group<K> }
    | { source: Source; sample: Sample; current(): boolean };

  // [LAW:no-ambient-temporal-coupling] A reading can transfer ownership
  // between independent selectors. Decide all of them before checking
  // claims or dating the change. Retain unrelated choices and samples.
  function publish(change: Change) {
    const releaseUnused: Stop[] = [];
    function binding(source: Source): Subscription {
      const existing = readings.get(source);
      if (existing)
        return "source" in change && source === change.source
          ? { stop: existing.stop, sample: change.sample }
          : existing;
      const pending = staged.get(source);
      if (pending) return pending;
      const fresh = watch(source);
      staged.set(source, fresh);
      releaseUnused.push(() => {
        if (staged.get(source) !== fresh) return;
        staged.delete(source);
        fresh.stop();
      });
      return fresh;
    }

    // [LAW:one-source-of-truth] A selector installed by another selector
    // joins the same change. Reuse earlier choices only for the exact
    // sample they saw, so a retry never repeats a callback.
    const choices = new Map<
      Selector<K>,
      { sample: Sample; rules: ReadonlyArray<Rule<K>> }
    >();

    function candidate() {
      const base = active;
      const installed = new Map(base.installed);
      const used = new Map<Source, Subscription>();
      function take(source: Source) {
        const current = used.get(source) ?? binding(source);
        used.set(source, current);
        return current.sample;
      }
      function choose(group: Selector<K>) {
        const sample = take(group.source);
        const prior = choices.get(group);
        if (prior) {
          if (prior.sample !== sample)
            throw new MotionError("A reading changed during installation");
          return prior.rules;
        }
        const rules = [...group.choose(sample.value)];
        choices.set(group, { sample, rules });
        return rules;
      }

      if ("remove" in change) installed.delete(change.remove);
      if ("add" in change)
        installed.set(
          change.add,
          "rules" in change ? change.rules : choose(change.add),
        );
      if ("source" in change)
        for (const group of installed.keys()) {
          if (typeof group === "function" || group.source !== change.source)
            continue;
          installed.set(group, choose(group));
          if (base !== active) return;
        }
      if (base !== active) return;
      const next = roster(installed, take);
      return base === active ? { next, used } : undefined;
    }

    try {
      let result;
      do {
        result = candidate();
        open();
        if ("source" in change && !change.current()) return;
      } while (!result);
      const { next, used } = result;
      // A staged subscription cannot publish yet. Its notification
      // invalidates the initial sample even if no group was replaced.
      for (const [source, binding] of staged)
        if (used.get(source) === binding && !binding.current())
          throw new MotionError("A reading changed during installation");
      const changed = host.apply(next.claims);
      const retired: Stop[] = [];
      for (const [source, binding] of readings)
        if (!used.has(source)) retired.push(binding.stop);
      active = next;
      readings = used;
      for (const [source, binding] of staged)
        if (used.get(source) === binding) staged.delete(source);
      refreshStreams();
      if (changed) host.wake();
      runAll(retired);
    } finally {
      runAll(releaseUnused);
    }
  }

  function install(change: Addition) {
    open();
    try {
      publish(change);
    } catch (cause) {
      if (cause instanceof MotionError) throw cause;
      throw failure("Cannot install motion rules", cause);
    }
  }

  function remove(group: Group<K>) {
    if (active.installed.has(group)) publish({ remove: group });
  }

  function accepted(source: Source) {
    const subscription = readings.get(source);
    if (!subscription)
      throw new MotionError("A replacement cannot subscribe to a new reading");
    return subscription.sample;
  }

  function compatible(next: Roster<K>) {
    open();
    if (next.bindings !== active.bindings)
      throw new MotionError("Motion installations or readings have changed");
  }

  return {
    current: () => active,
    // [LAW:effects-at-boundaries] A replacement can redistribute the
    // existing sources. Only live installation can change subscriptions.
    prepare(base, changes) {
      compatible(base);
      if (!changes.length) return base;
      const next = new Map(base.installed);
      const replaced = new Set<Installation>();
      for (const { installation, rules } of changes) {
        if (!next.has(installation))
          throw new MotionError("Expected a live installation in this world");
        if (replaced.has(installation))
          throw new MotionError(
            "An installation can be replaced only once per edit",
          );
        replaced.add(installation);
        next.set(installation, rules);
      }
      const used = new Set<Source>();
      const result = roster(
        next,
        (source) => {
          used.add(source);
          return accepted(source);
        },
        base.bindings,
      );
      const { kicks } = result.claims;
      if (
        used.size !== readings.size ||
        kicks.size !== connected.size ||
        [...kicks.keys()].some((source) => !connected.has(source))
      )
        throw new MotionError(
          "A replacement cannot change input subscriptions",
        );
      return result;
    },
    adopt(next) {
      compatible(next);
      active = next;
    },
    use(...rules) {
      // [LAW:one-source-of-truth] The cleanup itself names the group,
      // so it removes the latest rules even after replay.
      const stop = (() => remove(stop)) as Installation<K>;
      install({ add: stop, rules });
      return stop;
    },
    select<T>(
      source: Reading<T>,
      choose: (value: T) => ReadonlyArray<Rule<K>>,
    ) {
      // [LAW:types-are-the-program] The source and its selector travel
      // together. Only samples from this source are passed to choose.
      const group: Selector<K> = {
        source,
        choose: (value) => choose(value as T),
      };
      install({ add: group });
      return () => remove(group);
    },
    dispose() {
      closed = true;
      const stops = [
        ...connected.values(),
        ...Array.from(readings.values(), (r) => r.stop),
      ];
      active = empty;
      readings.clear();
      connected.clear();
      runAll(stops);
    },
  };
}
