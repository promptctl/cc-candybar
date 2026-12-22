import {
  MotionError,
  failure,
  runAll,
  type Reading,
  type Stop,
  type Vec,
} from "./contract.js";
import { connect, type Stream } from "./events.js";
import {
  resolve,
  sampleInput,
  type Claims,
  type Proposal,
  type Rule,
  type Setup,
} from "./rules.js";
import { admit, kickInput, type Impulse } from "./values.js";

interface Host<K> {
  apply(next: Claims<K>): boolean;
  wake(): void;
  fault(input: object, error: MotionError): void;
  deliver(source: Stream<Vec>, keys: readonly K[], impulse: Impulse): Stop;
}

interface Group {
  unsubscribe?: Stop;
  revision: number;
}

interface Selection<K> {
  rules: Array<Rule<K>>;
  stops: Stop[];
}

// [LAW:decomposition] A group owns its choice of rules, a world owns the
// combined claims, and a camera never acquires a behavior subscription.
export function groups<K>(host: Host<K>): Setup<K> & { dispose(): void } {
  let installed = new Map<Group, Selection<K>>();
  let kicks = new Map<Stream<Vec>, K[]>();
  const connected = new Map<Stream<Vec>, Stop>();
  let closed = false;

  function open() {
    if (closed) throw new MotionError("Motion world is disposed");
  }

  function deliver(source: Stream<Vec>, value: Vec) {
    const keys = kicks.get(source)!;
    let impulse: Impulse;
    try {
      impulse = admit(kickInput.value, value, `${keys.join(",")}.kick`);
    } catch (cause) {
      const error = failure("Cannot deliver motion input", cause);
      return () => host.fault(source, error);
    }
    return host.deliver(source, keys, impulse);
  }

  function publish(owner: Group, selection?: Selection<K>) {
    const previous = installed.get(owner);
    const next = new Map(installed);
    if (selection) next.set(owner, selection);
    else next.delete(owner);
    const claims = resolve(Array.from(next.values(), (s) => s.rules));
    // [LAW:no-ambient-temporal-coupling] Resolve the complete proposal
    // before changing the previous installation. Only package-owned stream
    // registration runs between solver acceptance and publication.
    const changed = host.apply(claims);
    installed = next;
    kicks = claims.kicks;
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
    if (changed) host.wake();
    if (previous && previous.stops !== selection?.stops)
      runAll(previous.stops.splice(0));
  }

  function watch<T>(source: Reading<T>, update: () => void) {
    return source.subscribe(() => {
      try {
        update();
      } catch (cause) {
        host.fault(source, failure("Cannot change motion rules", cause));
      }
    });
  }

  // [LAW:one-source-of-truth] Each installed reading owns one slot.
  // Only its notifications sample it again. A refused edit leaves the
  // other slots and the last accepted value available to the next change.
  function replace(
    owner: Group,
    proposed: ReadonlyArray<Proposal<K>>,
    revision: number,
  ) {
    const stops: Stop[] = [];
    const rules: Array<Rule<K>> = [];
    try {
      for (const input of proposed) {
        if (!(sampleInput in input)) {
          rules.push(input);
          continue;
        }
        const index = rules.length;
        let version = 0;
        stops.push(
          watch(input.source, () => {
            if (installed.get(owner)?.stops !== stops) return;
            const attempt = ++version;
            const value = input[sampleInput]();
            const current = installed.get(owner);
            if (attempt !== version || current?.stops !== stops) return;
            const updated = current.rules.slice();
            updated[index] = value;
            publish(owner, { rules: updated, stops });
          }),
        );
        rules.push(input[sampleInput]());
      }
      open();
      if (owner.revision === revision) publish(owner, { rules, stops });
    } finally {
      if (installed.get(owner)?.stops !== stops) runAll(stops.splice(0));
    }
  }

  function remove(owner: Group) {
    const current = installed.get(owner);
    if (!current) return;
    owner.revision++;
    if (current.rules.length) publish(owner);
    else installed.delete(owner);
    owner.unsubscribe?.();
  }

  return {
    use(...rules) {
      open();
      const owner: Group = { revision: 0 };
      replace(owner, rules, 0);
      return () => remove(owner);
    },
    select<T>(
      input: Reading<T>,
      choose: (value: T) => ReadonlyArray<Proposal<K>>,
    ) {
      open();
      const owner: Group = { revision: 0 };
      function select() {
        if (!installed.has(owner)) return;
        const attempt = ++owner.revision;
        const rules = [...choose(input.get())];
        // [LAW:no-ambient-temporal-coupling] A selector may trigger a more
        // recent choice or stop the installation while it is being read.
        if (owner.revision === attempt && installed.has(owner))
          replace(owner, rules, attempt);
      }
      try {
        owner.unsubscribe = watch(input, select);
        // [LAW:single-enforcer] Until registration returns, only this
        // call owns the stop. Admission transfers it to the group.
        if (closed) {
          owner.unsubscribe();
          throw new MotionError("Motion world is disposed");
        }
        installed.set(owner, { rules: [], stops: [] });
        select();
      } catch (cause) {
        remove(owner);
        throw failure("Cannot install motion rules", cause);
      }
      return () => remove(owner);
    },
    dispose() {
      closed = true;
      const stops = [...connected.values()];
      for (const [owner, selection] of installed) {
        stops.push(...selection.stops.splice(0));
        if (owner.unsubscribe) stops.push(owner.unsubscribe);
      }
      installed.clear();
      kicks.clear();
      connected.clear();
      runAll(stops);
    },
  };
}
