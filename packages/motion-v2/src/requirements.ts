// [LAW:one-source-of-truth] Selection belongs to the consumer. Only the
// resulting uses survive admission, even if the provider changes later.
export interface Use<Ref> {
  readonly role: PropertyKey;
  readonly reading: Ref;
}

export function select<K extends PropertyKey, Ref extends object>(
  roles: readonly K[],
  provider: Readonly<Record<K, Ref | undefined>>,
  readable: (candidate: Ref) => boolean,
) {
  const declared = [...roles];
  const seen = new Set<PropertyKey>();
  for (const role of declared) {
    const property = typeof role === "number" ? String(role) : role;
    if (seen.has(property))
      return { cause: "duplicate role", target: roles, role } as const;
    seen.add(property);
  }
  const uses: Use<Ref>[] = [];
  for (const role of declared) {
    const reading = provider[role];
    if (reading === undefined)
      return { cause: "missing endpoint", target: provider, role } as const;
    uses.push({ role, reading });
  }
  // A later getter can retire an earlier selection.
  for (const { role, reading } of uses)
    if (!readable(reading))
      return { cause: "inactive endpoint", target: reading, role } as const;
  return { uses } as const;
}

export function requirements<Ref extends object>() {
  const incoming = new Map<object, Set<Use<Ref>>>();
  return {
    first(target: object): Use<Ref> | undefined {
      return incoming.get(target)?.values().next().value;
    },
    retain(uses: readonly Use<Ref>[]) {
      for (const use of uses) {
        const previous = incoming.get(use.reading);
        if (previous) previous.add(use);
        else incoming.set(use.reading, new Set([use]));
      }
      return () => {
        for (const use of uses) {
          const current = incoming.get(use.reading);
          current?.delete(use);
          if (!current?.size) incoming.delete(use.reading);
        }
      };
    },
  };
}
