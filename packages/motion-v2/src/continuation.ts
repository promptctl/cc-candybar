import {
  isSlot,
  inactive,
  Query,
  type Identity,
  type Events,
  type Receiving,
  type InputEnd,
  type Lifetime,
  type Local,
  type Reference,
  type Reading,
  type registry,
} from "./access.js";
import {
  captureFrontier,
  orderSteps,
  type Frontier,
  type Execution,
} from "./frontier.js";
import {
  checkRequests,
  type SavedSchedule,
  type Scheduled,
  type Request,
  type Timing,
} from "./schedule.js";
import type { OutputBinding } from "./output.js";
import type { Recipients } from "./contribution.js";
import type { Scalar } from "./values.js";
import type { SavedReader } from "./occurrence.js";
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
export interface Checkpoint<
  W extends symbol,
  Timed extends boolean = false,
  E extends readonly Scalar[] = readonly [],
> {
  readonly [original]: [W, Timed, E];
}
// Stored values and outstanding submissions flow into the new assembly.
// Its emissions must still fit every saved cursor.
type Data<R> =
  R extends Lifetime<symbol>
    ? [
        R extends Reference<symbol, infer T, never> ? [T] : [],
        R extends InputEnd<symbol, infer Q>
          ? [Q, R extends Receiving<symbol, never> ? true : false]
          : [],
        R extends Events<symbol, infer E> ? [E] : [],
      ]
    : never;
// Two independently selected references can be paired only when every
// possible selection agrees. A single store may still hold a union value.
type Mismatch<A, B> = A extends unknown
  ? B extends unknown
    ? [Data<A>, Data<B>] extends [Data<B>, Data<A>]
      ? never
      : [A, B]
    : never
  : never;
type Compatible<A, B> = [Mismatch<A, B>] extends [never] ? unknown : never;
export interface Pair<Old extends symbol, W extends symbol> {
  outputs(owner: Identity<Old>): ReadonlyArray<OutputBinding<Old>>;
  route(owner: Identity<Old>): Recipients<Old>;
  appointment(owner: Identity<Old>): Scheduled<Old>;
  retired(target: Identity<Old>): Lifetime<W>;
  endpoint(owner: Identity<Old>, role: PropertyKey): Identity<Old>;
  <S extends Lifetime<Old>, R extends Lifetime<W>>(
    saved: S,
    fresh: Local<R> & NoInfer<Compatible<S, R>>,
  ): Local<R>;
}
type Key = Identity<symbol>;
type Admission =
  | { kind: "work" }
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
  schedule: SavedSchedule;
  readers: readonly SavedReader[];
}

// Saved identities are keys only. The record holds neither provider functions
// nor a route back to a world or a host.
const checkpoints = new WeakMap<object, State>();
export function save<W extends symbol>(
  revision: number,
  version: string,
  members: ReturnType<typeof registry<W>>,
  execution: Execution<W>,
  readers: readonly SavedReader[],
  clock?: ClockState,
  scheduled: ReadonlyArray<Scheduled<W>> = [],
) {
  const admissions = new Map<Key, Admission>();
  const frontier = captureFrontier(execution, members);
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
    } else if (frontier.steps.has(id)) {
      admissions.set(id, { kind: "work" });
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
  const ticket = Object.freeze({}) as Checkpoint<W, boolean, readonly Scalar[]>;
  checkpoints.set(ticket, {
    revision,
    version,
    admissions,
    readers,
    frontier,
    clock,
    schedule: new Map(
      scheduled.map((request, position) => [
        request.owner,
        { request, position },
      ]),
    ),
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
  state: State | undefined,
  retiredKeys: ReadonlyMap<Key, Lifetime<W>>,
  locals: Map<object, Key>,
  declare: (pair: Pair<Old, W>) => T,
) {
  function bind<R extends Lifetime<W>>(key: Lifetime<Old>, name: Local<R>) {
    if (locals.has(name) || !state?.admissions.has(key))
      throw new Unsupported(key, "expected a distinct saved admission");
    locals.set(name, key);
    return name;
  }
  function endpoint(owner: Identity<Old>, role: PropertyKey): Identity<Old> {
    const entry = state?.admissions.get(owner);
    if (entry?.kind === "work") {
      const input = state?.frontier.steps
        .get(owner)
        ?.inputs.find((saved) => roleKey(saved.role) === roleKey(role));
      if (!input) throw new Unsupported(owner, "expected a saved input");
      return input.endpoint as Identity<Old>;
    }
    const matches =
      entry && "roles" in entry
        ? entry.roles.filter((saved) => roleKey(saved.role) === roleKey(role))
        : [];
    const match = matches[0];
    if (!match || matches.length !== 1)
      throw new Unsupported(owner, "expected a unique saved role");
    return match.reading as Identity<Old>;
  }

  function outputs(owner: Identity<Old>) {
    const step = state?.frontier.steps.get(owner);
    if (!step) throw new Unsupported(owner, "expected a calculation");
    return step.outputs.map(({ target, coverage }) => ({
      target: target as Identity<Old>,
      coverage: coverage && { ...coverage },
    }));
  }
  function route(owner: Identity<Old>): Recipients<Old> {
    const step = state?.frontier.steps.get(owner);
    if (step?.kind !== "contribution")
      throw new Unsupported(owner, "expected a computed contribution");
    return { ...step.route } as Recipients<Old>;
  }
  function appointment(owner: Identity<Old>): Scheduled<Old> {
    const pending = state?.schedule.get(owner);
    if (!pending) throw new Unsupported(owner, "no scheduled work");
    return {
      ...pending.request,
      tick: { ...pending.request.tick },
    } as Scheduled<Old>;
  }
  function retired(key: Identity<Old>) {
    const ref = state && !state.admissions.has(key) && retiredKeys.get(key);
    if (!ref) throw new Unsupported(key, "expected a retired origin");
    return ref;
  }
  try {
    return declare(
      Object.assign(bind, { endpoint, outputs, route, appointment, retired }),
    );
  } finally {
    state = undefined;
  }
}
export function assembly<Old extends symbol, W extends symbol>(state: State) {
  const locals = new Map<object, Key>();
  const fresh = new Map<Key, Lifetime<W>>();
  const previous = new Map<object, Key>();
  function remember(key: Key) {
    if (!state.admissions.has(key) && !fresh.has(key)) {
      const ref = inactive<W>();
      fresh.set(key, ref);
      previous.set(ref, key);
    }
  }
  for (const { request } of state.schedule.values())
    if (request.kind === "release") remember(request.target);
  for (const reader of state.readers)
    for (const origin of reader.origins) remember(origin);
  function before(ref: Key) {
    const key = previous.get(ref);
    if (!key) throw new Unsupported(ref, "unpaired declaration");
    return key;
  }
  return {
    pair<R>(declare: (pair: Pair<Old, W>) => R) {
      return withPair<Old, W, R>(state, fresh, locals, declare);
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
      position(owner: Lifetime<W>) {
        return state.schedule.get(before(owner))?.position;
      },
      appointments(
        requests: ReadonlyArray<Request<W>>,
        calculations: ReadonlyArray<Calculation<W>>,
        timing: Timing<W>,
      ) {
        checkRequests(
          state.schedule,
          requests,
          before,
          (key, saved, position) => {
            const step =
              calculations[state.frontier.steps.get(key)?.index ?? -1];
            if (!step || !("evolve" in step.rule))
              throw new Unsupported(key, "missing scheduled participant");
            step.rule.cancelDeadline = timing.pending.add(
              {
                kind: saved.kind === "end wake" ? "end wake" : "wake",
                tick: saved.tick.value,
                cause: saved.cause,
                owner: step.owner,
              },
              undefined,
              position,
            );
          },
        );
      },
      value<T>(ref: Reading<W, T>): T {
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
        // orderSteps checks the complete calculation, including its input and output order.
        if (entry?.kind === "work") return;
        if (
          !entry ||
          !("roles" in entry) ||
          entry.kind !==
            (owner instanceof Query
              ? "query"
              : state.schedule.get(key)?.request.kind === "event"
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
