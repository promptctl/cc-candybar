import {
  Slot,
  type Claimable,
  type Lifetime,
  type Local,
  type Read,
  type Reading,
} from "./access.js";
import type { Operation } from "./description.js";

export interface Requirement<K extends PropertyKey, T> {
  readonly role: K;
  readonly accepts: Operation<T, boolean>;
}

// A consuming role is explicit. Other uses of the same location just read it.
export class Reservation<K extends PropertyKey> {
  declare private readonly exclusive: void;
  constructor(readonly role: K) {}
}
export function claim<const K extends PropertyKey>(role: K): Reservation<K> {
  return new Reservation(role);
}

type Declaration =
  | PropertyKey
  | Requirement<PropertyKey, never>
  | Reservation<PropertyKey>;
export type Declarations = readonly [Declaration, ...Declaration[]];
// Check each requirement before combining its keys with any wider keys.
// A provider must be usable by every rule that could be selected.
type Endpoint<W extends symbol, T, Draft> =
  | Reading<W, T>
  | (Draft extends true ? Local<Reading<W, T>> : never);
type Supply<W extends symbol, K extends PropertyKey, T, Draft> = (
  provider: Readonly<Record<K, Endpoint<W, T, Draft> | undefined>>,
) => void;
type Supplies<W extends symbol, D, Draft> =
  D extends Reservation<infer K>
    ? (
        provider: Readonly<
          Record<
            K,
            | Claimable<W>
            | (Draft extends true ? Local<Claimable<W>> : never)
            | undefined
          >
        >,
      ) => void
    : D extends Requirement<infer K, infer T>
      ? Supply<W, K, T, Draft>
      : D extends PropertyKey
        ? Supply<W, D, unknown, Draft>
        : never;
export type Endpoints<W extends symbol, D extends Declarations, Draft = false> =
  Supplies<W, D[number], Draft> extends (
    provider: infer P extends object,
  ) => void
    ? P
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
type Selected<W extends symbol> =
  | { readonly uses: ReadonlyArray<Use<W>>; readonly cause?: never }
  | {
      readonly cause:
        | "inactive endpoint"
        | "missing endpoint"
        | "missing role"
        | "duplicate role";
      readonly role: PropertyKey;
      readonly target: object;
    };

export function select<W extends symbol, D extends Declarations>(
  owner: Lifetime<W>,
  roles: D,
  provider: Endpoints<W, D, true>,
  resolve: (
    input: Endpoint<W, unknown, true>,
  ) => Reading<W, unknown> | undefined,
): Selected<W> {
  const declared = [];
  const seen = new Set<PropertyKey>();
  const count = roles.length;
  if (count === 0)
    return { cause: "missing role", target: roles, role: 0 } as const;
  for (let index = 0; index < count; index++) {
    const item = roles[index];
    if (item === undefined)
      return { cause: "missing role", target: roles, role: index } as const;
    const hasRule = typeof item === "object" || typeof item === "function";
    const role = hasRule ? item.role : item;
    const property = typeof role === "number" ? String(role) : role;
    if (seen.has(property))
      return { cause: "duplicate role", target: roles, role } as const;
    seen.add(property);
    const exclusive = item instanceof Reservation;
    const rule = hasRule && !exclusive ? item.accepts : undefined;
    declared.push({
      role,
      exclusive,
      accepts: rule && ((value: never) => Reflect.apply(rule, item, [value])),
    });
  }
  const uses: Array<Use<W>> = [];
  for (const { role, accepts, exclusive } of declared) {
    const input = (
      provider as Partial<Record<PropertyKey, Endpoint<W, unknown, true>>>
    )[role];
    if (input === undefined)
      return { cause: "missing endpoint", target: provider, role } as const;
    const reading = resolve(input);
    if (!reading)
      return { cause: "inactive endpoint", target: input, role } as const;
    // Endpoints pairs each operation with a reading of its own input type.
    uses.push({
      owner,
      exclusive,
      role,
      reading,
      accepts: accepts as Operation<unknown, boolean> | undefined,
    });
  }
  return { uses } as const;
}

function incompatible<W extends symbol>(
  { role, reading, accepts }: Use<W>,
  source: Read<unknown>,
) {
  if (accepts && !accepts(source.read()))
    return { cause: "incompatible endpoint", role, target: reading } as const;
  return undefined;
}

export function requirements<W extends symbol>() {
  const incoming = new Map<object, Set<Use<W>>>();
  // [LAW:one-source-of-truth] Subtract the exact departing owners without
  // changing what the currently accepted world retains.
  function* surviving(target: object, retiring: ReadonlySet<Lifetime<W>>) {
    const uses = incoming.get(target);
    if (uses) for (const use of uses) if (!retiring.has(use.owner)) yield use;
  }
  return {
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
      for (const use of surviving(target, retiring)) {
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
          if (!(reading instanceof Slot))
            return { cause: "not a slot", target: reading, role } as const;
          if (claimed.has(reading))
            return { cause: "slot occupied", target: reading, role } as const;
          for (const previous of surviving(reading, retiring))
            if (previous.exclusive)
              return { cause: "slot occupied", target: reading, role } as const;
          claimed.add(reading);
        }
      return undefined;
    },
    releaseConflict(retiring: ReadonlySet<Lifetime<W>>) {
      for (const target of retiring) {
        for (const use of surviving(target, retiring))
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
        const previous = incoming.get(use.reading);
        if (previous) previous.add(use);
        else incoming.set(use.reading, new Set([use]));
      }
      return (): undefined => {
        for (const use of uses) {
          const current = incoming.get(use.reading);
          current?.delete(use);
          if (!current?.size) incoming.delete(use.reading);
        }
      };
    },
  };
}
