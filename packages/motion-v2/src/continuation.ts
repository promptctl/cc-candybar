import {
  isSlot,
  Query,
  type Identity,
  type Lifetime,
  type Local,
  type Reference,
  type registry,
} from "./access.js";
import {
  captureFrontier,
  orderSteps,
  type Frontier,
  type Execution,
} from "./frontier.js";
import type { ClockState } from "./clock.js";
import type { Calculation } from "./order.js";
import { roleKey, type Use } from "./requirements.js";
import { Unsupported, savedData } from "./provision.js";
export { Unsupported } from "./provision.js";

export interface Continuation {
  readonly guarantee: "exact" | "numerical agreement";
  readonly version: string;
}
declare const original: unique symbol;
export interface Checkpoint<W extends symbol, Timed extends boolean = false> {
  readonly [original]: [W, Timed];
}
export interface Pair<Old extends symbol, W extends symbol> {
  endpoint(owner: Identity<Old>, role: PropertyKey): Identity<Old>;
  <R extends Lifetime<W>>(
    saved: NoInfer<
      R extends Reference<symbol, infer T> ? Reference<Old, T> : Lifetime<Old>
    >,
    fresh: Local<R>,
  ): Local<R>;
}
type Key = Identity<symbol>;
type Admission =
  | { kind: "value" | "slot"; value: unknown }
  | {
      kind: "link" | "query" | "producer";
      roles: ReadonlyArray<{
        role: PropertyKey;
        reading: Key;
        exclusive: boolean;
        checked: boolean;
      }>;
    };
interface State {
  revision: number;
  version: string;
  admissions: Map<Key, Admission>;
  frontier: Frontier;
  clock?: ClockState;
}

// Saved identities are keys only. The record holds neither provider functions
// nor a route back to a world or a host.
const checkpoints = new WeakMap<object, State>();
export function save<W extends symbol>(
  revision: number,
  version: string,
  members: ReturnType<typeof registry<W>>,
  execution: Execution<W>,
  clock?: ClockState,
) {
  const admissions = new Map<Key, Admission>();
  for (const [id, member] of members.entries()) {
    if (member.kind === "value") {
      const value = savedData(id, () => {
        if (!member.storage.copy)
          throw new Unsupported(id, "storage has no exact continuation");
        return member.storage.read();
      });
      admissions.set(id, {
        kind: isSlot(id) ? "slot" : "value",
        value,
      });
    } else {
      const roles = member.uses.map(
        ({ role, reading, exclusive, accepts }) => ({
          role,
          reading,
          exclusive,
          checked: !!accepts,
        }),
      );
      admissions.set(id, { kind: member.kind, roles });
    }
  }
  const ticket = Object.freeze({}) as Checkpoint<W, boolean>;
  checkpoints.set(ticket, {
    revision,
    version,
    admissions,
    frontier: captureFrontier(execution, members),
    clock,
  });
  return ticket;
}
export function saved(ticket: object, version: string) {
  const state = checkpoints.get(ticket);
  if (!state) throw new Unsupported(ticket, "expected a checkpoint");
  if (state.version !== version)
    throw new Unsupported(ticket, "incompatible assembly version");
  return state;
}
function withPair<Old extends symbol, W extends symbol, T>(
  admissions: State["admissions"] | undefined,
  locals: Map<object, Key>,
  declare: (pair: Pair<Old, W>) => T,
) {
  function bind<R extends Lifetime<W>>(key: Lifetime<Old>, name: Local<R>) {
    if (locals.has(name) || !admissions?.has(key))
      throw new Unsupported(key, "expected a distinct saved admission");
    locals.set(name, key);
    return name;
  }
  function endpoint(owner: Identity<Old>, role: PropertyKey): Identity<Old> {
    const entry = admissions?.get(owner);
    const matches =
      entry && "roles" in entry
        ? entry.roles.filter((saved) => roleKey(saved.role) === roleKey(role))
        : [];
    const match = matches[0];
    if (!match || matches.length !== 1)
      throw new Unsupported(owner, "expected a unique saved role");
    return match.reading as Identity<Old>;
  }

  try {
    return declare(Object.assign(bind, { endpoint }));
  } finally {
    admissions = undefined;
  }
}
export function assembly<Old extends symbol, W extends symbol>(state: State) {
  const locals = new Map<object, Key>();
  const fresh = new Map<Key, Lifetime<W>>();
  const previous = new Map<object, Key>();
  function before(ref: Key) {
    const key = previous.get(ref);
    if (!key) throw new Unsupported(ref, "unpaired declaration");
    return key;
  }
  return {
    pair<R>(declare: (pair: Pair<Old, W>) => R) {
      return withPair<Old, W, R>(state.admissions, locals, declare);
    },
    identity: fresh.get.bind(fresh),
    participant: (target: object) => previous.get(target) ?? target,
    seed: {
      revision: state.revision,
      frontier: state.frontier,
      before,
      binding(key: Key) {
        const ref = fresh.get(key);
        if (!ref) throw new Unsupported(key, "missing participant");
        return ref;
      },
      bind(
        names: ReadonlyMap<object, Lifetime<W>>,
        calculations: Array<Calculation<W>>,
      ) {
        for (const [name, ref] of names) {
          const key = locals.get(name);
          if (!key || fresh.has(key))
            throw new Unsupported(
              key ?? ref,
              "unpaired or repeated declaration",
            );
          fresh.set(key, ref);
          previous.set(ref, key);
        }
        for (const key of state.admissions.keys())
          if (!fresh.has(key))
            throw new Unsupported(key, "missing declaration");
        if (locals.size !== names.size)
          throw new Unsupported(locals, "foreign declaration");
        orderSteps(state.frontier, calculations, before);
      },
      value<T>(ref: Reference<W, T>): T {
        const key = before(ref),
          entry = state.admissions.get(key);
        if (
          !entry ||
          !("value" in entry) ||
          isSlot(ref) !== (entry.kind === "slot")
        )
          throw new Unsupported(key, "incompatible storage");
        return entry.value as T;
      },
      connection(owner: Lifetime<W>, uses: ReadonlyArray<Use<W>>) {
        const key = before(owner),
          entry = state.admissions.get(key);
        if (
          !entry ||
          !("roles" in entry) ||
          entry.kind !==
            (owner instanceof Query
              ? "query"
              : state.frontier.steps.get(key)?.kind === "evolution"
                ? "producer"
                : "link") ||
          entry.roles.length !== uses.length ||
          uses.some(({ role, reading, exclusive, accepts }, i) => {
            const old = entry.roles[i];
            return (
              !old ||
              old.role !== role ||
              !Object.is(fresh.get(old.reading), reading) ||
              old.exclusive !== exclusive ||
              old.checked !== !!accepts
            );
          })
        )
          throw new Unsupported(key, "incompatible ordered roles");
      },
    },
  };
}
export type Seed<W extends symbol> = ReturnType<
  typeof assembly<symbol, W>
>["seed"];
