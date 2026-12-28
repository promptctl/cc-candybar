import { attempt } from "./provision.js";
import {
  isSlot,
  type Claimable,
  type Identity,
  type Lifetime,
  type Local,
  type Read,
  type Reading,
} from "./access.js";
import type { Operation } from "./description.js";

export function roleKey(role: PropertyKey) {
  return typeof role === "number" ? String(role) : role;
}
export interface Requirement<K extends PropertyKey, T> {
  readonly role: K;
  readonly consumes?: never;
  readonly accepts: Operation<T, boolean>;
}

// A consuming role is explicit. Other uses of the same location just read it.
export interface Reservation<K extends PropertyKey, T = unknown> {
  readonly accepts?: Operation<T, boolean>;
  readonly role: K;
  readonly consumes: 1;
}
export function claim<const K extends PropertyKey>(role: K): Reservation<K> {
  return { role, consumes: 1 };
}

type Declaration =
  | PropertyKey
  | Requirement<PropertyKey, never>
  | Reservation<PropertyKey, never>;
export type Declarations = readonly [Declaration, ...Declaration[]];
// Check each requirement before combining its keys with any wider keys.
// A provider must be usable by every rule that could be selected.
type SuppliedRef<Ref, Draft> = Ref | (Draft extends true ? Local<Ref> : never);
type Supply<K extends PropertyKey, Ref, Draft> = (
  provider: Readonly<Record<K, SuppliedRef<Ref, Draft> | undefined>>,
) => void;
type Supplies<W extends symbol, D, Draft> =
  D extends Reservation<infer K, infer T>
    ? Supply<K, Claimable<W> & Reading<W, T>, Draft>
    : D extends Requirement<infer K, infer T>
      ? Supply<K, Reading<W, T>, Draft>
      : D extends PropertyKey
        ? Supply<D, Reading<W, unknown>, Draft>
        : never;
export type Endpoints<W extends symbol, D extends Declarations, Draft = false> =
  Supplies<W, D[number], Draft> extends (
    provider: infer P extends object,
  ) => void
    ? P
    : never;

type Key<D> = D extends { readonly role: infer K } ? K : D;
// A dynamic key without an index signature makes no promise about the
// selected type. A tuple position and its decimal spelling are one key.
export type Alias<K> = K extends number
  ? `${K}`
  : K extends `${infer N extends number}`
    ? number extends N
      ? never
      : N
    : never;
// A tuple supplies its declared positions. Its number index does not
// describe arbitrary properties such as "-1" or "1.5".
type SelectedKey<P, K> = P extends readonly unknown[]
  ? K extends number
    ? `${K}` extends keyof P
      ? `${K}`
      : never
    : K extends keyof P
      ? K
      : never
  : K extends keyof P
    ? K
    : Alias<K> extends keyof P
      ? Alias<K>
      : never;
type Missing<P, K> = P extends unknown
  ? K extends PropertyKey
    ? [SelectedKey<P, K>] extends [never]
      ? K
      : never
    : never
  : never;
type Required<D> = D extends { readonly role: infer K } ? K : never;
export type Provider<D extends Declarations, P> = P &
  ([Missing<NoInfer<P>, Required<D[number]>>] extends [never]
    ? unknown
    : never);
export type Supplied<P, D> = P extends unknown
  ? [Missing<P, Key<D>>] extends [never]
    ? P[SelectedKey<P, Key<D>> & keyof P]
    : unknown
  : never;

export interface Use<W extends symbol> {
  readonly owner: Lifetime<W>;
  readonly exclusive: boolean;
  readonly role: PropertyKey;
  readonly reading: Reading<W, unknown>;
  readonly accepts?: Operation<unknown, boolean>;
}

// [LAW:one-source-of-truth] Only resolved uses survive admission. Preserve the
// author’s rule and its key before calling any of the provider's getters.
type Selected<W extends symbol, Extra> =
  | { readonly uses: ReadonlyArray<Use<W> & Extra>; readonly cause?: never }
  | {
      readonly cause:
        | "inactive endpoint"
        | "missing endpoint"
        | "missing role"
        | "duplicate role";
      readonly role: PropertyKey;
      readonly target: object;
    };

export function select<
  W extends symbol,
  Endpoint extends object,
  Extra extends { reading: Reading<W, unknown> },
>(
  owner: Lifetime<W>,
  roles: Declarations,
  provider: object,
  get: <S, K extends keyof S>(source: S, key: K) => S[K],
  resolve: (input: Endpoint) => Extra | undefined,
): Selected<W, Extra> {
  const declared = [];
  const seen = new Set<PropertyKey>();
  const count = get(roles, "length");
  if (count === 0)
    return { cause: "missing role", target: roles, role: 0 } as const;
  for (let index = 0; index < count; index++) {
    const item = get<Declarations, number>(roles, index);
    if (item === undefined)
      return { cause: "missing role", target: roles, role: index } as const;
    const hasRule = typeof item === "object" || typeof item === "function";
    const role = hasRule ? get(item, "role") : item;
    const property = roleKey(role);
    if (seen.has(property))
      return { cause: "duplicate role", target: roles, role } as const;
    seen.add(property);
    const exclusive = hasRule && get(item, "consumes") === 1;
    const rule = hasRule ? get(item, "accepts") : undefined;
    declared.push({
      role,
      exclusive,
      accepts: rule && ((value: never) => Reflect.apply(rule, item, [value])),
    });
  }
  const uses: Array<Use<W> & Extra> = [];
  for (const { role, accepts, exclusive } of declared) {
    const input = get(provider as Partial<Record<PropertyKey, Endpoint>>, role);
    if (input === undefined)
      return { cause: "missing endpoint", target: provider, role } as const;
    const selected = resolve(input);
    if (!selected)
      return { cause: "inactive endpoint", target: input, role } as const;
    // Endpoints pairs each operation with a reading of its own input type.
    uses.push({
      owner,
      exclusive,
      role,
      ...selected,
      accepts: accepts as Operation<unknown, boolean> | undefined,
    });
  }
  return { uses } as const;
}

function incompatible<W extends symbol>(
  { role, reading, accepts, owner }: Use<W>,
  source: Read<unknown>,
) {
  if (
    accepts &&
    !attempt(owner, () => accepts(attempt(reading, () => source.read())))
  )
    return { cause: "incompatible endpoint", role, target: reading } as const;
  return undefined;
}

export interface Endpoint<W extends symbol> {
  readonly role: PropertyKey;
  readonly endpoint: Identity<W>;
  readonly exclusive: boolean;
}
export function endpoint<W extends symbol>({
  role,
  reading,
  exclusive,
}: Use<W>): Endpoint<W> {
  return { role, endpoint: reading, exclusive };
}
export interface Claim<W extends symbol> {
  readonly owner: Identity<W>;
  readonly endpoints: ReadonlyArray<Endpoint<W>>;
}

export function requirements<W extends symbol>() {
  // One entry per actual use. A slot's sole consuming entry is addressable
  // directly even if many independent readers share its location.
  interface Index {
    readonly readers: Set<Use<W>>;
    validators?: Set<Use<W>>;
    occupant?: { use: Use<W>; group: ReadonlyArray<Use<W>> };
  }
  const incoming = new Map<object, Index>();
  // [LAW:one-source-of-truth] Subtract the exact departing owners without
  // changing what the currently accepted world retains.
  function* surviving(
    target: object,
    retiring: ReadonlySet<Lifetime<W>> | undefined,
    purpose: "release" | "change",
  ) {
    const uses = incoming.get(target);
    if (!uses) return;
    const claim = uses.occupant?.use;
    if (claim && !retiring?.has(claim.owner)) yield claim;
    if (uses.validators)
      for (const use of uses.validators)
        if (!retiring?.has(use.owner)) yield use;
    if (purpose === "release")
      for (const use of uses.readers) if (!retiring?.has(use.owner)) yield use;
  }
  return {
    *uses() {
      for (const target of incoming.keys())
        yield* surviving(target, undefined, "release");
    },
    claimAt(slot: Claimable<W>): Claim<W> | undefined {
      const accepted = incoming.get(slot)?.occupant;
      if (!accepted) return undefined;
      return {
        owner: accepted.use.owner,
        endpoints: accepted.group.map(endpoint),
      };
    },
    checkConnection(
      uses: ReadonlyArray<Use<W>>,
      resolve: (target: Reading<W, unknown>) => Read<unknown> | undefined,
    ) {
      // A later getter can retire an earlier selection. Resolve the whole
      // connection before requesting data from any of its endpoints.
      const checks = [];
      for (const use of uses) {
        const storage = resolve(use.reading);
        if (!storage)
          return {
            cause: "inactive endpoint",
            target: use.reading,
            role: use.role,
          } as const;
        if (use.accepts) checks.push({ use, storage });
      }
      for (const { use, storage } of checks) {
        const conflict = incompatible(use, storage);
        if (conflict) return conflict;
      }
      return undefined;
    },
    checkChange(
      target: Reading<W, unknown>,
      source: Read<unknown>,
      retiring: ReadonlySet<Lifetime<W>>,
    ) {
      for (const use of surviving(target, retiring, "change")) {
        const conflict = incompatible(use, source);
        if (conflict) return conflict;
      }
      return undefined;
    },
    capacityConflict(
      links: ReadonlyArray<{ uses: ReadonlyArray<Use<W>> }>,
      retiring: ReadonlySet<Lifetime<W>>,
    ) {
      const claimed = new Set<Reading<W, unknown>>();
      for (const { uses } of links)
        for (const { reading, role, exclusive } of uses) {
          if (!exclusive) continue;
          if (!isSlot(reading))
            return { cause: "not a slot", target: reading, role } as const;
          const previous = incoming.get(reading)?.occupant?.use;
          if (
            claimed.has(reading) ||
            (previous && !retiring.has(previous.owner))
          )
            return { cause: "slot occupied", target: reading, role } as const;
          claimed.add(reading);
        }
      return undefined;
    },
    releaseConflict(retiring: ReadonlySet<Lifetime<W>>) {
      for (const target of retiring) {
        for (const use of surviving(target, retiring, "release"))
          return {
            cause: "required endpoint",
            target,
            role: use.role,
          } as const;
      }
      return undefined;
    },
    retain(uses: ReadonlyArray<Use<W>>) {
      for (const use of uses) {
        let entries = incoming.get(use.reading);
        if (!entries)
          incoming.set(use.reading, (entries = { readers: new Set() }));
        if (use.exclusive) entries.occupant = { use, group: uses };
        else if (use.accepts) (entries.validators ??= new Set()).add(use);
        else entries.readers.add(use);
      }
      return {
        uses,
        retire(): undefined {
          for (const use of uses) {
            const current = incoming.get(use.reading);
            // The retiring claim may have been replaced in this same edit.
            if (!current) continue;
            if (current.occupant?.use === use) delete current.occupant;
            else if (use.accepts) current.validators?.delete(use);
            else current.readers.delete(use);
            if (
              !current.readers.size &&
              !current.occupant &&
              !current.validators?.size
            )
              incoming.delete(use.reading);
          }
        },
      };
    },
  };
}
