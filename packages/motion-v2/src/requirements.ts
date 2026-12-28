import type { Admission, Rejection, Target } from "./binding.js";

export interface Requirement {
  readonly connection: Admission;
  readonly target: Admission;
  readonly role: PropertyKey;
  readonly accepts?: (read: () => unknown) => boolean;
  readonly claim?: true;
}

export type Requirements = ReadonlyMap<Admission, readonly Requirement[]>;

// [LAW:one-source-of-truth] Store a requirement at its input. A value edit
// checks only that input. Withdrawing a relationship removes its requirements.
export function arrangement(
  current: Requirements,
  additions: readonly Requirement[],
  retired: ReadonlyMap<Admission, string>,
) {
  if (!additions.length && !retired.size) return current;
  const next = new Map<Admission, Requirement[]>();
  function insert(use: Requirement) {
    const group = next.get(use.target);
    if (group) group.push(use);
    else next.set(use.target, [use]);
  }
  for (const group of current.values())
    for (const use of group) if (!retired.has(use.connection)) insert(use);
  for (const use of additions) insert(use);
  return next;
}

interface Endpoint {
  readonly capacity?: 1;
  read(): unknown;
}

// [LAW:composability] A swap can be checked only after all the surviving
// and proposed uses of this particular endpoint are known.
export function check(
  group: readonly Requirement[],
  endpoint: Endpoint | undefined,
  name: (ref: Admission) => Target<symbol>,
  changed: (use: Requirement) => boolean,
): Rejection | undefined {
  let claim: Admission | undefined;
  for (const use of group) {
    function conflict(cause: string): Rejection {
      return {
        accepted: false,
        target: name(use.target),
        connection: name(use.connection),
        requirement: String(use.role),
        cause,
      };
    }
    if (!endpoint) return conflict("missing endpoint");
    if (use.accepts && changed(use) && !use.accepts(endpoint.read))
      return conflict("incompatible endpoint");
    if (!use.claim) continue;
    if (!endpoint.capacity) return conflict("no declared capacity");
    if (claim)
      return {
        ...conflict("competing claims"),
        conflicts: [name(claim), name(use.connection)],
      };
    claim = use.connection;
  }
  return undefined;
}

export function rebind(
  prior: Requirements,
  ref: (old: Admission) => Admission,
): Requirements {
  const bindings = Array.from(prior.values()).flatMap((group) =>
    group.map((use) => ({
      ...use,
      target: ref(use.target),
      connection: ref(use.connection),
    })),
  );
  return arrangement(new Map(), bindings, new Map());
}
