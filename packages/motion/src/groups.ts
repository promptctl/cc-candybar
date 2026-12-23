import {
  MotionError,
  failure,
  runAll,
  type Reading,
  type Stop,
} from "./contract.js";
import type { Stream } from "./events.js";
import {
  resolve,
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
  apply(next: Roster<K>): boolean;
  published(changed: boolean): void;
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
  readonly samples: Samples;
  readonly installed: ReadonlyMap<Group<K>, ReadonlyArray<Rule<K>>>;
  readonly claims: ReturnType<typeof resolve<K>>;
}

export type Samples = ReadonlyMap<Source, Sample>;
export type ReadSample = (source: Source) => Sample;

interface Groups<K> extends Setup<K> {
  current(): Roster<K>;
  stage(): {
    read: ReadSample;
    prepare(next: Roster<K>): () => Stop;
    dispose(): void;
  };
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
  read: ReadSample,
): Roster<K> {
  const samples = new Map<Source, Sample>();
  function take(source: Source) {
    const sample = samples.get(source) ?? read(source);
    samples.set(source, sample);
    return sample;
  }
  for (const group of installed.keys())
    if (typeof group !== "function") take(group.source);
  const claims = resolve(installed.values(), (input, path) =>
    typeof input === "number" ? input : take(input.source).setting(input, path),
  );
  return { installed, claims, samples };
}

export function recorded(samples: Samples, base?: Samples): ReadSample {
  return (source) => {
    const sample = samples.get(source) ?? base?.get(source);
    if (!sample) throw new MotionError("Missing recorded reading");
    return sample;
  };
}

// [LAW:effects-at-boundaries] A live change owns only the choices it
// made. Copying its whole roster would silently redo unrelated edits.
export function liveChange<K>(before: Roster<K>, next: Roster<K>) {
  const removed = [...before.installed.keys()].filter(
    (group) => !next.installed.has(group),
  );
  const choices = [...next.installed].filter(
    ([group, rules]) => before.installed.get(group) !== rules,
  );
  const { samples } = next;
  return (base: Roster<K>) => {
    const installed = new Map(base.installed);
    for (const group of removed) installed.delete(group);
    for (const [group, rules] of choices) installed.set(group, rules);
    return roster(installed, recorded(samples, base.samples));
  };
}

// [LAW:effects-at-boundaries] Replaying a replacement resolves ownership
// against the branch, using the samples accepted with the original input.
export function replaceRules<K>(
  base: Roster<K>,
  changes: ReadonlyArray<Replacement<K>>,
  read: ReadSample,
): Roster<K> {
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
  return roster(next, read);
}

// [LAW:decomposition] A group owns its choice of rules. The world owns
// one subscription and one accepted sample per reading, across all groups.
export function groups<K>(host: Host<K>): Groups<K> {
  let readings = new Map<Source, Subscription>();
  const empty = roster<K>(new Map(), (source) => new Sample(source.get()));
  let active = empty;
  // A selector can install a second group on its own reading before
  // either group commits. They share the first subscription and sample.
  const staged = new Map<Source, ReturnType<typeof watch>>();
  const world = Symbol("motion world");
  let closed = false;

  function open() {
    if (closed) throw new MotionError("Motion world is disposed");
  }

  function deliver(
    source: Stream<Impulse>,
    keys: readonly K[],
    value: Impulse,
  ) {
    try {
      requireImpulse(value, `${keys.join(",")}.kick`);
    } catch (cause) {
      const error = failure("Cannot deliver motion input", cause);
      return () => host.fault(source, error);
    }
    return host.deliver(source, keys, value);
  }

  // [LAW:one-source-of-truth] Each stream owns one slot for this world.
  // A route captures all the targets of this revision, including repeats.
  // Updating the slots runs no application code or subscription cleanup.
  function adopt(next: Roster<K>) {
    const { kicks } = next.claims;
    for (const route of active.claims.kicks.keys())
      if (!kicks.has(route)) route(world, null);
    for (const [route, { source, keys }] of kicks)
      route(world, (value) => deliver(source, keys, value));
    active = next;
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
      // An external disposer cannot change the outcome of the edit that
      // retired this binding, or hide the cause of a refused installation.
      try {
        release();
      } catch (cause) {
        host.fault(source, failure("Cannot release motion input", cause));
      }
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

  // [LAW:single-enforcer] A live notification or an edit can change the
  // set of sources. The old routes own input until the new ones are ready.
  function stage(change?: Change) {
    const releaseUnused: Stop[] = [];
    function binding(source: Source): Subscription {
      const existing = readings.get(source);
      if (existing)
        return change && "source" in change && source === change.source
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

    function read(source: Source) {
      return binding(source).sample;
    }

    function prepare(next: Roster<K>) {
      open();
      if (next === active) return () => () => {};
      const used = new Map<Source, Subscription>();
      for (const [source, expected] of next.samples) {
        const actual = binding(source);
        if (!Object.is(expected.value, actual.sample.value))
          throw new MotionError("A live reading differs from the saved value");
        used.set(source, actual);
      }
      open();
      for (const [source, lease] of staged)
        if (used.get(source) === lease && !lease.current())
          throw new MotionError("A reading changed during installation");
      const retired: Stop[] = [];
      for (const [source, lease] of readings)
        if (!used.has(source)) retired.push(lease.stop);
      return () => {
        adopt(next);
        readings = used;
        for (const [source, lease] of staged)
          if (used.get(source) === lease) staged.delete(source);
        return () => runAll(retired);
      };
    }
    return { read, prepare, dispose: () => runAll(releaseUnused) };
  }

  // [LAW:no-ambient-temporal-coupling] A reading can transfer ownership
  // between independent selectors. Decide all of them before checking
  // claims or dating the change. Retain unrelated choices and samples.
  function publish(change: Change) {
    const inputs = stage(change);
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
      function choose(group: Selector<K>) {
        const sample = inputs.read(group.source);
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
      const next = roster(installed, inputs.read);
      return base === active ? next : undefined;
    }

    try {
      let result;
      do {
        result = candidate();
        open();
        if ("source" in change && !change.current()) return;
      } while (!result);
      const adopt = inputs.prepare(result);
      const changed = host.apply(result);
      const release = adopt();
      host.published(changed);
      release();
    } finally {
      inputs.dispose();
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

  return {
    current: () => active,
    stage,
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
      const stops = Array.from(readings.values(), (r) => r.stop);
      adopt(empty);
      readings.clear();
      runAll(stops);
    },
  };
}
