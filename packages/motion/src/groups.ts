import {
  MotionError,
  failure,
  runAll,
  type Reading,
  type Stop,
  type Vec,
} from "./contract.js";
import { connect, type Stream } from "./events.js";
import { resolve, type Claims, type Rule, type Setup } from "./rules.js";

interface Host<K> {
  apply(next: Claims<K>): boolean;
  wake(): void;
  fault(input: object, error: MotionError): void;
  deliver(source: Stream<Vec>, keys: readonly K[], impulse: Vec): Stop;
}

interface Group {
  unsubscribe?: Stop;
}

// [LAW:decomposition] A group owns its choice of rules, a world owns the
// combined claims, and a camera never acquires a behavior subscription.
export function groups<K>(host: Host<K>): Setup<K> & { dispose(): void } {
  let installed = new Map<Group, ReadonlyArray<Rule<K>>>();
  let kicks = new Map<Stream<Vec>, K[]>();
  const connected = new Map<Stream<Vec>, Stop>();
  let closed = false;

  function open() {
    if (closed) throw new MotionError("Motion world is disposed");
  }

  function replace(owner: Group, rules?: ReadonlyArray<Rule<K>>) {
    open();
    const next = new Map(installed);
    if (rules) next.set(owner, rules);
    else next.delete(owner);
    const claims = resolve(next.values());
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
      if (connected.has(source)) continue;
      connected.set(
        source,
        source[connect]((impulse) =>
          host.deliver(source, kicks.get(source)!, impulse),
        ),
      );
    }
    if (changed) host.wake();
  }

  function remove(owner: Group) {
    const rules = installed.get(owner);
    if (!rules) return;
    if (rules.length) replace(owner);
    else installed.delete(owner);
    owner.unsubscribe?.();
  }

  return {
    use(...rules) {
      const owner: Group = {};
      replace(owner, rules);
      return () => remove(owner);
    },
    select<T>(input: Reading<T>, choose: (value: T) => ReadonlyArray<Rule<K>>) {
      open();
      const owner: Group = {};
      let revision = 0;
      function select() {
        const attempt = ++revision;
        const rules = [...choose(input.get())];
        // [LAW:no-ambient-temporal-coupling] A selector may trigger a more
        // recent choice or stop the installation while it is being read.
        if (revision === attempt && installed.has(owner)) replace(owner, rules);
      }
      try {
        owner.unsubscribe = input.subscribe(() => {
          if (!installed.has(owner)) return;
          try {
            select();
          } catch (cause) {
            host.fault(input, failure("Cannot change motion rules", cause));
          }
        });
        // [LAW:single-enforcer] Until registration returns, only this
        // call owns the stop. Admission transfers it to the group.
        if (closed) {
          owner.unsubscribe();
          throw new MotionError("Motion world is disposed");
        }
        installed.set(owner, []);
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
      for (const owner of installed.keys())
        if (owner.unsubscribe) stops.push(owner.unsubscribe);
      installed.clear();
      kicks.clear();
      connected.clear();
      runAll(stops);
    },
  };
}
