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
interface Group<K> {
  readonly source?: Source;
  choose(value: unknown): ReadonlyArray<Rule<K>>;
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

// [LAW:decomposition] A group owns its choice of rules. The world owns
// one subscription and one accepted sample per reading, across all groups.
export function groups<K>(host: Host<K>): Setup<K> & { dispose(): void } {
  let installed = new Map<Group<K>, ReadonlyArray<Rule<K>>>();
  let readings = new Map<Source, Subscription>();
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
    const acquired = new Map<Source, ReturnType<typeof watch>>();
    function binding(source: Source): Subscription {
      const existing = readings.get(source);
      if (existing)
        return "source" in change && source === change.source
          ? { stop: existing.stop, sample: change.sample }
          : existing;
      const staged = acquired.get(source);
      if (staged) return staged;
      const fresh = watch(source);
      acquired.set(source, fresh);
      return fresh;
    }

    try {
      const choices = new Map<Group<K>, ReadonlyArray<Rule<K>>>();
      if ("add" in change) {
        const group = change.add;
        const value = group.source && binding(group.source).sample.value;
        choices.set(group, [...group.choose(value)]);
      } else if ("source" in change) {
        for (const group of installed.keys()) {
          if (group.source !== change.source || !installed.has(group)) continue;
          choices.set(group, [...group.choose(change.sample.value)]);
          if (!change.current()) return;
        }
      }

      // A newly acquired setting can change another group in subscribe
      // or get. Resolve against that change, reusing the samples already
      // taken. Never call selectors twice for one notification.
      function candidate() {
        const base = installed;
        const next = new Map(base);
        if ("remove" in change) next.delete(change.remove);
        for (const [group, rules] of choices)
          if ("add" in change || next.has(group)) next.set(group, rules);
        const used = new Map<Source, Subscription>();
        function take(source: Source) {
          const current = used.get(source) ?? binding(source);
          used.set(source, current);
          return current.sample;
        }
        for (const group of next.keys()) if (group.source) take(group.source);
        const claims = resolve(next.values(), (input, path) =>
          typeof input === "number"
            ? input
            : take(input.source).setting(input, path),
        );
        return { base, next, used, claims };
      }

      let result = candidate();
      open();
      while (result.base !== installed) {
        if ("source" in change && !change.current()) return;
        result = candidate();
        open();
      }
      if ("source" in change && !change.current()) return;
      const { next, used, claims } = result;
      // A second getter can change the first before either is installed.
      // Refuse that stale initial choice rather than publishing it forever.
      for (const [source, binding] of acquired)
        if (used.get(source) === binding && !binding.current())
          throw new MotionError("A reading changed during installation");
      const changed = host.apply(claims);
      const retired: Stop[] = [];
      for (const [source, binding] of readings)
        if (!used.has(source)) retired.push(binding.stop);
      installed = next;
      readings = used;
      for (const [source, binding] of acquired)
        if (used.get(source) === binding) acquired.delete(source);
      refreshStreams(claims.kicks);
      if (changed) host.wake();
      runAll(retired);
    } finally {
      runAll(Array.from(acquired.values(), (r) => r.stop));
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
      return install({ choose: () => rules });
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
