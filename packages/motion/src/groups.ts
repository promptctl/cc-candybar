import {
  MotionError,
  failure,
  runAll,
  type Reading,
  type Stop,
} from "./contract.js";
import { connect, type Stream } from "./events.js";
import { resolve, type Claims, type Rule, type Setup } from "./rules.js";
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
type Group<K> =
  | { readonly rules: ReadonlyArray<Rule<K>> }
  | { readonly source: Source; choose(value: unknown): ReadonlyArray<Rule<K>> };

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

// [LAW:decomposition] A group owns its choice of rules. The world owns
// one subscription and one accepted sample per reading, across all groups.
export function groups<K>(host: Host<K>): Setup<K> & { dispose(): void } {
  let installed = new Map<Group<K>, ReadonlyArray<Rule<K>>>();
  let readings = new Map<Source, Subscription>();
  // A selector can install a second group on its own reading before
  // either group commits. They share the first subscription and sample.
  const staged = new Map<Source, ReturnType<typeof watch>>();
  let kicks = new Map<Stream<Impulse>, K[]>();
  const connected = new Map<Stream<Impulse>, Stop>();
  let closed = false;

  function open() {
    if (closed) throw new MotionError("Motion world is disposed");
  }

  function deliver(source: Stream<Impulse>, value: Impulse) {
    const keys = kicks.get(source)!;
    try {
      requireImpulse(value, `${keys.join(",")}.kick`);
    } catch (cause) {
      const error = failure("Cannot deliver motion input", cause);
      return () => host.fault(source, error);
    }
    return host.deliver(source, keys, value);
  }

  function refreshStreams(next: Map<Stream<Impulse>, K[]>) {
    kicks = next;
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

  type Change =
    | { add: Group<K> }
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
      Group<K>,
      { sample: Sample; rules: ReadonlyArray<Rule<K>> }
    >();

    function candidate() {
      const base = installed;
      const next = new Map(base);
      const used = new Map<Source, Subscription>();
      function take(source: Source) {
        const current = used.get(source) ?? binding(source);
        used.set(source, current);
        return current.sample;
      }
      function choose(group: Group<K>) {
        if ("rules" in group) return group.rules;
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

      if ("remove" in change) next.delete(change.remove);
      if ("add" in change) next.set(change.add, choose(change.add));
      for (const group of next.keys()) {
        if ("rules" in group) continue;
        if ("source" in change && group.source === change.source)
          next.set(group, choose(group));
        else take(group.source);
        if (base !== installed) return;
      }
      const claims = resolve(next.values(), (input, path) =>
        typeof input === "number"
          ? input
          : take(input.source).setting(input, path),
      );
      return base === installed ? { next, used, claims } : undefined;
    }

    try {
      let result;
      do {
        result = candidate();
        open();
        if ("source" in change && !change.current()) return;
      } while (!result);
      const { next, used, claims } = result;
      // A staged subscription cannot publish yet. Its notification
      // invalidates the initial sample even if no group was replaced.
      for (const [source, binding] of staged)
        if (used.get(source) === binding && !binding.current())
          throw new MotionError("A reading changed during installation");
      const changed = host.apply(claims);
      const retired: Stop[] = [];
      for (const [source, binding] of readings)
        if (!used.has(source)) retired.push(binding.stop);
      installed = next;
      readings = used;
      for (const [source, binding] of staged)
        if (used.get(source) === binding) staged.delete(source);
      refreshStreams(claims.kicks);
      if (changed) host.wake();
      runAll(retired);
    } finally {
      runAll(releaseUnused);
    }
  }

  function install(group: Group<K>) {
    open();
    try {
      publish({ add: group });
    } catch (cause) {
      if (cause instanceof MotionError) throw cause;
      throw failure("Cannot install motion rules", cause);
    }
    return () => {
      if (installed.has(group)) publish({ remove: group });
    };
  }

  return {
    use(...rules) {
      return install({ rules });
    },
    select<T>(
      source: Reading<T>,
      choose: (value: T) => ReadonlyArray<Rule<K>>,
    ) {
      // [LAW:types-are-the-program] The source and its selector travel
      // together. Only samples from this source are passed to choose.
      return install({ source, choose: (value) => choose(value as T) });
    },
    dispose() {
      closed = true;
      const stops = [
        ...connected.values(),
        ...Array.from(readings.values(), (r) => r.stop),
      ];
      installed.clear();
      readings.clear();
      kicks.clear();
      connected.clear();
      runAll(stops);
    },
  };
}
