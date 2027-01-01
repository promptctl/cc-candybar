declare const scope: unique symbol;
declare const authority: unique symbol;
const receivingResult = Symbol.for("@promptctl/candymotion/receiving-result");
const receivingTarget = Symbol.for("@promptctl/candymotion/receiving-target");
const receivingRoute = Symbol.for("@promptctl/candymotion/receiving-route");
const relatedRoute = Symbol.for("@promptctl/candymotion/related-route");

// [LAW:types-are-the-program] An issued reference can be passed with only
// the authority needed by its recipient. Resolution preserves that restriction.
class Access<W extends symbol, Use> {
  declare private readonly admission: void;
  declare readonly [scope]: W;
  declare readonly [authority]: Use;

  [receivingResult]() {
    return computedResult(liveInputs.get(this)?.route);
  }

  [receivingTarget]() {
    return liveInputs.get(this)?.target;
  }

  [receivingRoute]() {
    return liveInputs.get(this)?.route;
  }

  [relatedRoute]<W extends symbol, Q>(select: (value: Q) => unknown) {
    const input = liveInputs.get(this);
    if (input?.route.kind !== "external")
      throw RangeError("expected an issued external receiver");
    const ref = inactive<W>();
    liveInputs.set(ref, {
      target: input.target,
      route: {
        kind: "external",
        select: (value) => select(value as Q),
        output: input.route.output,
      },
    });
    return ref as Receiving<W, Q>;
  }
}

export interface Read<T> {
  readonly read: () => T;
}
export interface Retire {
  readonly retire: () => undefined;
}
export interface Prepared<T> extends Read<T> {
  readonly publish: () => undefined;
  readonly discard?: () => undefined;
}
export interface Stored<T, Next = T> extends Read<T> {
  readonly prepare: (next: Next) => Prepared<T>;
}

// A provider resolves the member at use time, including after relocation.
// Preparation leaves live data alone. Publish and retire complete synchronously.
export type Location<T, Next = T> = Stored<T, Next> &
  Retire & {
    // Capture the current reading and return a fresh view on each use,
    // even after publication of a later value.
    readonly retain?: () => () => T;
    // The accepted reading contains all state needed by a fresh allocation.
    // A restored reading must itself be a valid initial write.
    readonly continuation?: { readonly exact: (saved: T) => T & Next };
  };

export interface Source<T> extends Read<T> {
  readonly select: () => () => T;
}
export interface Retainable<T> extends Source<T> {
  readonly retain?: () => () => T;
  readonly copy?: (sample: unknown) => T;
}
export type Storage<T, Next = T> = Stored<T, Next> & Retainable<T>;
export function source<T>(select: () => () => T): Source<T> {
  return { select, read: () => select()() };
}

export type Reading<W extends symbol, T> = Access<W, Read<T>>;
export type Sample<W extends symbol> = (use: {
  readonly reading: Reading<W, unknown>;
}) => () => unknown;
export type Evaluation<W extends symbol, T> = (sample: Sample<W>) => T;
export class Query<W extends symbol, T> extends Access<
  W,
  Retire & { evaluate: () => T }
> {}

export type Identity<W extends symbol> = Access<W, unknown>;
export type Lifetime<W extends symbol> = Access<W, Retire>;
export function inactive<W extends symbol>(): Lifetime<W> {
  const id = new Access<W, Retire>();
  Object.freeze(id);
  return id;
}
export interface Emits<E> {
  readonly occurrence: E;
}
export type Events<W extends symbol, E> = Access<W, Emits<E>>;
export interface Produces<R> {
  readonly bindings: () => R;
}
export type Transformation<W extends symbol, R> = Access<
  W,
  Retire & Produces<R>
>;
// A transfer may use a receiving endpoint without giving its holder
// the authority to submit a one-sided amount.
interface Accepts<Q> {
  readonly receive: (amount: Q) => void;
}
export type InputEnd<W extends symbol, Q> = Access<W, Retire & Accepts<Q>>;
export interface Inlet<Q> extends Accepts<Q> {
  readonly external: true;
}
export type Receiving<W extends symbol, Q> = Access<W, Retire & Inlet<Q>>;
interface AcceptsComputed<Q, T> extends Accepts<Q> {
  readonly computed: true;
  readonly result: T;
}
export type ComputedReceiving<W extends symbol, Q, T = unknown> = Access<
  W,
  Retire & AcceptsComputed<Q, T>
>;
// A client may give away fewer commands. A restore must still pair the
// exact stored type, even if a wider command happens to accept that data.
declare const saved: unique symbol;
interface Value<T, Next> extends Stored<T, Next>, Retire {
  readonly [saved]: (value: T) => T;
}
export type Reference<W extends symbol, T, Next = T> = Access<
  W,
  Value<T, Next>
>;

declare const capacity: unique symbol;
export type Claimable<W extends symbol> = Reading<W, unknown> & {
  readonly [capacity]: 1;
};
export class Slot<W extends symbol, T> extends Access<W, Value<T, T>> {
  declare readonly [capacity]: 1;
}

export function isSlot<W extends symbol>(
  endpoint: Identity<W>,
): endpoint is Claimable<W> {
  return endpoint instanceof Slot;
}

// A local name cannot designate a live member, even after acceptance.
declare const binding: unique symbol;
const declareInput = Symbol.for("@promptctl/candymotion/declare-input");
export class Local<Ref> {
  declare private readonly local: void;
  declare readonly [binding]: Ref;

  [declareInput]<W extends symbol, R extends Lifetime<W>>(
    this: Local<Lifetime<W>>,
    route: InputRoute<Local<Reading<W, unknown>>>,
  ): Local<R> {
    if (localInputs.has(this)) throw Error("expected a receiver declaration");
    const name = new Local<R>();
    localInputs.set(name, { target: this, route });
    return name;
  }

  [receivingResult]() {
    return computedResult(localInputs.get(this)?.route);
  }
}

type Selection = (value: unknown) => unknown;
type InputRoute<Output> =
  | { readonly kind: "paired" }
  | {
      readonly kind: "external";
      readonly select: Selection;
      readonly purpose?: symbol;
      readonly output?: Output;
    }
  | {
      readonly kind: "computed";
      readonly select: Selection;
      readonly output: Output;
    };
const localInputs = new WeakMap<
  object,
  {
    readonly target: Local<Lifetime<symbol>>;
    readonly route: InputRoute<Local<Reading<symbol, unknown>>>;
  }
>();
const liveInputs = new WeakMap<
  object,
  {
    readonly target: Lifetime<symbol>;
    readonly route: InputRoute<Reading<symbol, unknown>>;
  }
>();

function computedResult<T>(route: InputRoute<T> | undefined) {
  return route?.kind === "computed" ? route.output : undefined;
}

export function pairedInput<W extends symbol, Q>(target: Local<Lifetime<W>>) {
  return target[declareInput]<W, InputEnd<W, Q>>({ kind: "paired" });
}

export function externalInput<W extends symbol, Q, T>(
  target: Local<Receiving<W, T>>,
  select: (value: Q) => NoInfer<T>,
  purpose?: symbol,
  output?: Local<Reading<W, unknown>>,
) {
  return target[declareInput]<W, Receiving<W, Q>>({
    kind: "external",
    select: (value) => select(value as Q),
    purpose,
    output,
  });
}

// [LAW:locality-or-seam] A domain can issue another input view of the same
// receiver. The issuing copy resolves its own live target.
export function relatedInput<W extends symbol, I, Q>(
  target: Receiving<W, I>,
  select: (value: Q) => unknown,
) {
  return target[relatedRoute]<W, Q>(select);
}

// A solved amount belongs to the interval that produced it. It cannot be
// submitted to a future interval's inbox.
export function computedInput<W extends symbol, Q, I, T>(
  target: Local<Receiving<W, I>>,
  output: Local<Reading<W, T>>,
  select: (value: Q) => NoInfer<I>,
) {
  return target[declareInput]<W, ComputedReceiving<W, Q, T>>({
    kind: "computed",
    output,
    select: (value) => select(value as Q),
  });
}

export function computedOutput<W extends symbol, Q, T>(
  ref: ComputedReceiving<W, Q, T> | Local<ComputedReceiving<W, Q, T>>,
) {
  // Resolve through the issuer, including a compatible installed package copy.
  const output = ref[receivingResult]();
  if (!output) throw RangeError("expected the receiving owner's result");
  return output as Reading<W, T> | Local<Reading<W, T>>;
}

// A receiving view shares its owner's lifetime and inbox. It carries its
// own authority and appears in the receipt, with no additional world work.
export function bindInput<W extends symbol>(
  name: object,
  names: Map<object, Lifetime<W>>,
) {
  const input = localInputs.get(name);
  if (!input) return undefined;
  const target = names.get(input.target);
  if (!target) return undefined;
  const { route } = input;
  const ref = inactive<W>();
  if (route.kind === "computed") {
    const output = names.get(route.output) as Reading<W, unknown> | undefined;
    if (!output) return undefined;
    liveInputs.set(ref, { target, route: { ...route, output } });
  } else if (route.kind === "external") {
    const output =
      route.output &&
      (names.get(route.output) as Reading<W, unknown> | undefined);
    if (route.output && !output) return undefined;
    liveInputs.set(ref, { target, route: { ...route, output } });
  } else liveInputs.set(ref, { target, route });
  names.set(name, ref);
  return ref;
}

export function receivingOwner<W extends symbol>(
  ref: Lifetime<W>,
): Lifetime<W> {
  // [LAW:one-source-of-truth] Resolve views through their issuing copy.
  return (ref?.[receivingTarget]?.() as Lifetime<W> | undefined) ?? ref;
}

export function inputRoute<W extends symbol>(ref: Lifetime<W>) {
  return ref?.[receivingRoute]?.();
}

export interface Association<W extends symbol> {
  readonly role: PropertyKey;
  readonly reading: Reading<W, unknown>;
  readonly exclusive: boolean;
  readonly accepts?: (value: unknown) => boolean;
}
export interface Retained<W extends symbol> extends Retire {
  readonly uses: ReadonlyArray<Association<W>>;
}
type Member<W extends symbol> = Retire &
  (
    | {
        readonly kind: "value";
        version: number;
        readonly storage: Retainable<unknown>;
        readonly onRetired?: (revision: number) => void;
      }
    | (Retained<W> &
        (
          | { readonly kind: "link" | "producer" }
          | {
              readonly kind: "query";
              readonly evaluate: Evaluation<W, unknown>;
            }
        ))
  );

function noResource(): undefined {}
// [LAW:single-enforcer] An entry and its authority are issued together.
// A lifetime by itself never grants access to storage.
export function registry<W extends symbol>() {
  const members = new Map<Identity<W>, Member<W>>();
  const lookup: ReadonlyMap<object, Member<W>> = members;
  const emits = (target: object) => lookup.get(target)?.kind === "producer";
  let sequence = 0;

  function value<T, Next = T>(
    ref: Reference<W, T, Next>,
  ): Storage<T, Next> | undefined;
  function value<T>(ref: Reading<W, T>): Retainable<T> | undefined;
  function value(ref: object) {
    const entry = lookup.get(ref);
    return entry?.kind === "value" ? entry.storage : undefined;
  }

  function reserve<
    T,
    Next = T,
    R extends Reference<W, T, Next> = Reference<W, T, Next>,
  >(ref: R) {
    Object.freeze(ref);
    return {
      ref,
      enroll(
        storage: Storage<T, Next>,
        retire: Retire["retire"] = noResource,
        onRetired?: (revision: number) => void,
      ): Reference<W, T, Next> {
        members.set(ref, {
          kind: "value",
          storage,
          retire,
          onRetired,
          version: 0,
        });
        return ref;
      },
    };
  }

  return {
    entries: () => members.entries(),
    identities() {
      return Array.from(members, ([id, { kind }]) => ({
        id,
        kind: isSlot(id) ? ("slot" as const) : kind,
      }));
    },
    reserve: <T, Next = T>() =>
      reserve<T, Next>(new Access<W, Value<T, Next>>()),
    slot: <T>() => reserve<T, T, Slot<W, T>>(new Slot<W, T>()),
    value,
    // A partial edit must still be based on the same live publication.
    // This stamp says nothing about whether a physical reading has changed.
    snapshot() {
      const at = sequence;
      return {
        get publication() {
          return sequence;
        },
        unchanged(ref: Reading<W, unknown>) {
          const entry = members.get(ref);
          return entry?.kind === "value" && entry.version <= at;
        },
      };
    },
    publish(ref: Reading<W, unknown>, change: { publish: () => undefined }) {
      const entry = members.get(ref);
      if (entry?.kind !== "value") throw Error("lost write destination");
      change.publish();
      entry.version = ++sequence;
    },
    sample(use: { readonly reading: Reading<W, unknown> }) {
      const reading = value(use.reading);
      if (!reading) throw Error("lost required reading");
      return reading.select();
    },
    baseline(ref: Reading<W, unknown>) {
      const storage = value(ref);
      if (!storage) throw Error("lost required reading");
      const retain = storage.retain;
      if (retain) return retain();
      const copy = storage.copy;
      if (!copy) return undefined;
      // Detach before publication can change the underlying row.
      const saved = copy(storage.read());
      return () => copy(saved);
    },
    publishInto(destination: {
      add(ref: Identity<W>, member: Member<W>): void;
    }) {
      for (const [ref, member] of members) destination.add(ref, member);
      members.clear();
    },
    add(ref: Identity<W>, member: Member<W>) {
      members.set(ref, member);
    },
    get: (ref: Lifetime<W>) => members.get(ref),
    retire(ref: Lifetime<W>, revision: number) {
      const member = members.get(ref);
      if (member) {
        members.delete(ref);
        member.retire();
        if (member.kind === "value") member.onRetired?.(revision);
      }
    },
    dispose(revision: number) {
      // Release obligations before giving their endpoints back to providers.
      for (const member of members.values())
        if (member.kind !== "value") member.retire();
      for (const member of members.values())
        if (member.kind === "value") {
          member.retire();
          member.onRetired?.(revision);
        }
      members.clear();
    },
    query<T>(ref: Query<W, T>) {
      const member = members.get(ref);
      if (member?.kind === "query") return member.evaluate as Evaluation<W, T>;
      return undefined;
    },
    reserveQuery<T>() {
      const ref = new Query<W, T>();
      Object.freeze(ref);
      return {
        ref,
        enroll(connection: Retained<W>, evaluate: Evaluation<W, T>) {
          members.set(ref, { kind: "query", ...connection, evaluate });
        },
      };
    },
    emits,
    producers(retiring: Iterable<Identity<W>> = members.keys()) {
      return Array.from(retiring).filter(emits);
    },
    ids: () => members.keys(),
    reserveLink<Capability = unknown>() {
      const ref = new Access<W, Retire & Capability>();
      Object.freeze(ref);
      return {
        ref,
        enroll(connection: Retained<W>, kind: "link" | "producer" = "link") {
          members.set(ref, { kind, ...connection });
        },
      };
    },
  };
}
