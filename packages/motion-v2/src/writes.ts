import { overlaps, span, type Span, type Patch } from "./coverage.js";
import type { provision } from "./provision.js";
import type { Reading, Reference, Stored, registry } from "./access.js";

export interface Writes<W extends symbol> {
  set<T>(target: Reference<W, T>, next: NoInfer<T>): undefined;
  patch<T, V>(
    target: Reference<W, T>,
    selection: Patch<NoInfer<T>, V>,
    next: NoInfer<V>,
  ): undefined;
}

type Prepared = ReturnType<Stored<unknown>["prepare"]>;

interface Change extends Span {
  apply(previous: unknown): unknown;
}
interface Assignment {
  readonly parts?: Change[];
  version?: number;
  prepare(): Prepared | undefined;
}

// [LAW:one-source-of-truth] Each declared write keeps the pairing of the
// destination with its input. Only a prepared reading can enter validation.
export function writes<W extends symbol>(
  members: ReturnType<typeof registry<W>>,
  checkOpen: () => void,
  resources: ReturnType<typeof provision>,
) {
  const assignments = new Map<Reading<W, unknown>, Assignment>();
  let duplicate: Reading<W, unknown> | undefined;

  const commands: Writes<W> = {
    set(target, next) {
      checkOpen();
      if (assignments.has(target)) duplicate = target;
      else
        assignments.set(target, {
          prepare: () => members.value(target)?.prepare(next),
        });
    },
    patch<T, V>(target: Reference<W, T>, selection: Patch<T, V>, next: V) {
      checkOpen();
      const coverage = span(
        resources.get(selection, "start"),
        resources.get(selection, "end"),
      );
      const replace = resources.get(selection, "replace");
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
        ...coverage,
        apply: (previous) =>
          Reflect.apply(replace, selection, [previous as T, next]),
      });
      if (!current)
        assignments.set(target, {
          parts,
          prepare() {
            const location = members.value(target);
            if (!location) return undefined;
            const version = members.version(target);
            this.version = version;
            let combined = location.read();
            for (const part of parts) {
              if (version !== members.version(target)) return undefined;
              combined = part.apply(combined) as T;
            }
            return version === members.version(target)
              ? location.prepare(combined)
              : undefined;
          },
        });
    },
  };
  return {
    commands,
    check(retiring: ReadonlySet<object>) {
      if (duplicate)
        return { cause: "conflicting writes", target: duplicate } as const;
      for (const [target, assignment] of assignments) {
        if (retiring.has(target))
          return { cause: "conflicting writes", target } as const;
        if (!members.value(target))
          return { cause: "inactive reference", target } as const;
        if (
          assignment.version !== undefined &&
          assignment.version !== members.version(target)
        )
          return { cause: "conflicting writes", target } as const;
      }
      return undefined;
    },
    prepare() {
      const prepared = new Map<Reading<W, unknown>, Prepared>();
      for (const [target, assignment] of assignments) {
        const value = resources.write(target, () => assignment.prepare());
        if (!value) {
          resources.checkActive();
          return members.value(target)
            ? ({ cause: "conflicting writes", target } as const)
            : ({ cause: "inactive reference", target } as const);
        }
        prepared.set(target, value);
      }
      return { prepared } as const;
    },
  };
}
