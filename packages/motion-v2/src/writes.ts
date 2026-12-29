import { overlaps, patchOf, type Span, type Patch } from "./coverage.js";
import type { provision } from "./provision.js";
import type {
  Identity,
  Lifetime,
  Reading,
  Reference,
  Prepared,
  registry,
} from "./access.js";

export interface Writes<W extends symbol> {
  set<T, Next = T>(
    target: Reference<W, T, Next>,
    next: NoInfer<Next>,
  ): undefined;
  patch<T, V>(
    target: Reference<W, T>,
    selection: Patch<NoInfer<T>, V>,
    next: NoInfer<V>,
  ): undefined;
}

// A solver can supply the last reading used to retire an active body.
// An ordinary edit or material consequence cannot assign a retired target.
interface Origin<W extends symbol> {
  readonly kind: "calculation" | "consequence";
  readonly owner: Identity<W>;
}
export interface AssignmentRecord<W extends symbol> {
  readonly target: Identity<W>;
  readonly coverage?: Span;
  readonly origin?: Origin<W>;
}
interface Change<W extends symbol> extends Span {
  readonly owner?: Origin<W>;
  apply(previous: unknown): unknown;
}
type Assignment<W extends symbol> = {
  // A staged provider can be based on the current location even for a
  // whole assignment, e.g. adding one member to a native assembly.
  valid?: () => boolean;
  prepare: (unchanged: () => boolean) => Prepared<unknown> | undefined;
} & (
  | { readonly owner?: Origin<W>; readonly parts?: never }
  | { readonly parts: Array<Change<W>> }
);

// [LAW:one-source-of-truth] Each declared write keeps the pairing of the
// destination with its input. Only a prepared reading can enter validation.
export function writes<W extends symbol>(
  members: ReturnType<typeof registry<W>>,
  checkOpen: () => void,
  resources: ReturnType<typeof provision>,
) {
  const assignments = new Map<Reading<W, unknown>, Assignment<W>>();
  const prepared = new Map<Reading<W, unknown>, Prepared<unknown>>();
  function stage(target: Reading<W, unknown>, assignment: Assignment<W>) {
    const ready = prepared.get(target);
    if (ready) return ready;
    const baseline = members.snapshot();
    const at = baseline.publication;
    const valid = () =>
      baseline.publication === at || baseline.unchanged(target);
    assignment.valid = valid;
    const value = resources.write(
      target,
      () => assignment.prepare(valid),
      () => !!members.value(target),
    );
    if (value) prepared.set(target, value);
    return value;
  }
  let duplicate: Reading<W, unknown> | undefined;

  function changing<T>(
    target: Reference<W, T>,
    transform:
      | { parts: Array<Change<W>> }
      | { source: Lifetime<W>; apply: (current: T) => T },
  ): Assignment<W> {
    return {
      ...transform,
      prepare(unchanged) {
        const location = members.value(target);
        if (!location) return undefined;
        const valid = () =>
          unchanged() &&
          (!("source" in transform) || !!members.get(transform.source));
        let next = location.read();
        if ("apply" in transform) {
          if (!valid()) return undefined;
          next = transform.apply(next);
        } else
          for (const part of transform.parts) {
            if (!valid()) return undefined;
            next = part.apply(next) as T;
          }
        return valid() ? location.prepare(next) : undefined;
      },
    };
  }

  function declare(checkOpen: () => void, owner?: Origin<W>): Writes<W> {
    return {
      set(target, next) {
        checkOpen();
        if (assignments.has(target)) duplicate = target;
        else
          assignments.set(target, {
            owner,
            prepare: () => members.value(target)?.prepare(next),
          });
      },
      patch<T, V>(target: Reference<W, T>, selection: Patch<T, V>, next: V) {
        checkOpen();
        const coverage = patchOf(selection, resources.checkActive);
        const current = assignments.get(target);
        if (
          current &&
          (!current.parts ||
            current.parts.some((part) => overlaps(part, coverage)))
        ) {
          duplicate = target;
          return;
        }
        // All pieces in the group address exactly this reference, with one
        // backing type. A provider sees the entire change once.
        const parts = current?.parts ?? [];
        parts.push({
          owner,
          start: coverage.start,
          end: coverage.end,
          apply: (previous) => coverage.replace(previous as T, next),
        });
        if (!current) assignments.set(target, changing(target, { parts }));
      },
    };
  }
  return {
    update<T>(
      source: Lifetime<W>,
      target: Reference<W, T>,
      apply: (value: T) => T,
    ) {
      assignments.set(target, changing(target, { source, apply }));
    },
    commands: (owner: Lifetime<W>) =>
      declare(checkOpen, { kind: "calculation", owner }),
    *records(
      retiring: ReadonlySet<object>,
    ): IterableIterator<AssignmentRecord<W>> {
      for (const [target, assignment] of assignments) {
        if (retiring.has(target)) continue;
        if (assignment.parts)
          for (const { start, end, owner } of assignment.parts)
            yield { target, coverage: { start, end }, origin: owner };
        else yield { target, origin: assignment.owner };
      }
    },
    declare,
    written(ref: Reading<W, unknown>, owner: object) {
      const item = assignments.get(ref);
      return (
        !!item &&
        !item.parts &&
        item.owner?.kind === "consequence" &&
        item.owner.owner === owner
      );
    },
    covers(target: Reading<W, unknown>, range: Span | undefined) {
      const parts = assignments.get(target)?.parts;
      return !parts || parts.some((part) => overlaps(part, range));
    },
    check(
      retiring: ReadonlySet<object>,
      occupied: (
        target: object,
        range: Span | undefined,
        retiring: ReadonlySet<object>,
      ) => boolean,
    ) {
      if (duplicate)
        return { cause: "conflicting writes", target: duplicate } as const;
      for (const [target, assignment] of assignments) {
        if (!members.value(target))
          return { cause: "inactive reference", target } as const;
        const conflicts = (owner: Origin<W> | undefined, range?: Span) =>
          owner?.kind !== "calculation" &&
          (retiring.has(target) ||
            (owner && occupied(target, range, retiring)));
        const conflict = assignment.parts
          ? assignment.parts.some((part) => conflicts(part.owner, part))
          : conflicts(assignment.owner);
        if (conflict) return { cause: "conflicting writes", target } as const;
        if (assignment.valid && !assignment.valid())
          return { cause: "conflicting writes", target } as const;
      }
      return undefined;
    },
    current(target: Reading<W, unknown>) {
      const assignment = assignments.get(target);
      if (!assignment) return undefined;
      const value = stage(target, assignment);
      if (!value) throw Error("missing current result");
      return () => value.read();
    },
    prepare<Failure extends { cause: string }>(
      check?: () => Failure | undefined,
    ) {
      for (const [target, assignment] of assignments) {
        const value = stage(target, assignment);
        const stale = check?.();
        if (stale) return stale;
        if (!value) {
          resources.checkActive();
          return members.value(target)
            ? ({ cause: "conflicting writes", target } as const)
            : ({ cause: "inactive reference", target } as const);
        }
      }
      return { prepared } as const;
    },
  };
}
