import type { Read, Reading } from "./access.js";
import type { Operation } from "./description.js";

export interface Requirement<K extends PropertyKey, T> {
  readonly role: K;
  readonly accepts: Operation<T, boolean>;
}

type Declaration = PropertyKey | Requirement<PropertyKey, never>;
export type Declarations = readonly [Declaration, ...Declaration[]];
type Key<D> = D extends PropertyKey
  ? D
  : D extends Requirement<infer K, never>
    ? K
    : never;
// Each possible rule must accept the reading. One rule may itself accept
// several alternatives, such as both a number and its text representation.
type Rules<D, K> = D extends Declaration
  ? K extends Key<D>
    ? D extends Requirement<PropertyKey, never>
      ? D["accepts"]
      : Operation<unknown, boolean>
    : never
  : never;
type Input<D, K> = Rules<D, K> extends Operation<infer T, boolean> ? T : never;

export type Endpoints<W extends symbol, D extends Declarations> = {
  readonly [K in Key<D[number]>]: Reading<W, Input<D[number], K>> | undefined;
};

interface Use<W extends symbol> {
  readonly role: PropertyKey;
  readonly reading: Reading<W, unknown>;
  readonly accepts?: Operation<unknown, boolean>;
}

// [LAW:one-source-of-truth] Only resolved uses survive admission. Preserve the
// author’s rule and its key before calling any of the provider's getters.
export function select<W extends symbol, D extends Declarations>(
  roles: D,
  provider: Endpoints<W, D>,
) {
  const declared = [];
  const seen = new Set<PropertyKey>();
  for (let index = 0; index < roles.length; index++) {
    const item = roles[index];
    if (item === undefined)
      return { cause: "missing role", target: roles, role: index } as const;
    const role = typeof item === "object" ? item.role : item;
    const property = typeof role === "number" ? String(role) : role;
    if (seen.has(property))
      return { cause: "duplicate role", target: roles, role } as const;
    seen.add(property);
    declared.push({
      role,
      accepts: typeof item === "object" ? item.accepts : undefined,
    });
  }
  const uses: Array<Use<W>> = [];
  for (const { role, accepts } of declared) {
    const reading = provider[role as Key<D[number]>];
    if (reading === undefined)
      return { cause: "missing endpoint", target: provider, role } as const;
    // Endpoints pairs each operation with a reading of its own input type.
    uses.push({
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
    checkChange(target: Reading<W, unknown>, source: Read<unknown>) {
      const uses = incoming.get(target);
      if (uses)
        for (const use of uses) {
          const conflict = incompatible(use, source);
          if (conflict) return conflict;
        }
      return undefined;
    },
    first(target: object): Use<W> | undefined {
      return incoming.get(target)?.values().next().value;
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
