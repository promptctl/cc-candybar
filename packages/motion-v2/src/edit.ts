import type { dependencies } from "./dependencies.js";
import type { provision } from "./provision.js";
import type {
  Local,
  registry,
  Lifetime,
  Reference,
  Reading,
} from "./access.js";
import type { Interval, Step } from "./description.js";
import {
  additions,
  type Additions,
  type BatchEdit,
  type EvolutionEdit,
} from "./additions.js";
import type { requirements } from "./requirements.js";
import type { Description, Capture } from "./values.js";
import { writes, type Writes } from "./writes.js";

export interface Edit<W extends symbol> extends Writes<W>, Additions<W> {
  withdraw(target: Lifetime<W>): undefined;
  replace<T>(
    target: Lifetime<W>,
    description: Description<T>,
    ...policy: Capture<T>
  ): Local<Reference<W, T>>;
}

export type TimedEdit<W extends symbol> = Edit<W> &
  BatchEdit<W> &
  Omit<EvolutionEdit<W>, "receive">;

export type Selection<W extends symbol> =
  | ReadonlyArray<Local<Lifetime<W>>>
  | undefined;
type Bound<T> = T extends Local<infer Ref> ? Ref : never;
// Only numeric positions are published. An author can attach arbitrary
// metadata to the input tuple without making it part of the output.
type Issued<R> = { readonly [K in keyof R]: Bound<R[K]> };
type Positions<
  R extends readonly unknown[],
  A extends readonly unknown[] = readonly [],
> = number extends R["length"]
  ? readonly [...Issued<R>]
  : A["length"] extends R["length"]
    ? A
    : Positions<R, readonly [...A, Bound<R[A["length"]]>]>;
export type Bindings<R> = R extends readonly unknown[]
  ? Positions<R>
  : undefined;

// [LAW:locality-or-seam] Names and their proposed authorities live together
// until acceptance. Only explicitly returned positions cross that boundary.
export function proposal<W extends symbol, const R extends Selection<W>>(
  members: ReturnType<typeof registry<W>>,
  required: ReturnType<typeof requirements<W>>,
  graph: ReturnType<typeof dependencies<W>>,
  resources: ReturnType<typeof provision>,
  describe: ((draft: TimedEdit<W>) => R) | undefined,
  step: Step | undefined,
  interval: Interval | undefined,
) {
  let open = true;
  function checkOpen() {
    if (!open) throw Error("edit already submitted");
    resources.checkActive();
  }
  const retiring = new Set<Lifetime<W>>();
  let repeated: Lifetime<W> | undefined;
  const changes = writes(members, checkOpen, resources);
  let added: ReturnType<typeof additions<W>> | undefined;
  function adding() {
    checkOpen();
    return (added ??= additions<W>(resources, step)).commands;
  }

  function withdraw(target: Lifetime<W>): undefined {
    checkOpen();
    if (retiring.has(target)) repeated = target;
    retiring.add(target);
  }

  function declaration() {
    const draft: Edit<W> & EvolutionEdit<W> = {
      ...changes.commands,
      withdraw,
      replace(target, description, ...policy) {
        withdraw(target);
        return draft.install(description, ...policy);
      },
      admit(allocate) {
        return adding().admit(allocate);
      },
      slot(description, ...policy) {
        return adding().slot(description, ...policy);
      },
      install(description, ...policy) {
        return adding().install(description, ...policy);
      },
      receive(targets, receiver, ...integration) {
        return adding().receive(targets, receiver, ...integration);
      },
      submit(to, source, amount, ...policy) {
        return adding().submit(to, source, amount, ...policy);
      },
      contribute(to, supply, operation, roles, provider, project, ...policy) {
        return adding().contribute(
          to,
          supply,
          operation,
          roles,
          provider,
          project,
          ...policy,
        );
      },
      onInterval(operation) {
        return adding().onInterval(operation);
      },
      evolve(targets, rule, roles, provider, project) {
        return adding().evolve(targets, rule, roles, provider, project);
      },
      solve(targets, operation, roles, provider, project) {
        return adding().solve(targets, operation, roles, provider, project);
      },
      derive(target, operation, roles, provider, project) {
        return adding().derive(target, operation, roles, provider, project);
      },
      bind(operation, roles, provider, project) {
        return adding().bind(operation, roles, provider, project);
      },
      connect(roles, provider) {
        return adding().connect(roles, provider);
      },
    };
    return draft;
  }
  let returned: R | undefined;
  let round: ReturnType<typeof graph.evaluate> | undefined;
  try {
    if (describe) returned = describe(declaration());
    else
      round = graph.evaluate(
        changes.commands,
        members.sample,
        members.snapshot(),
        changes.current,
        resources,
        interval,
      );
  } finally {
    open = false;
  }

  // A declaration or any one output getter may have ended the world.
  const outputs: Array<Lifetime<W>> = [];
  if (returned) {
    const count = resources.get(returned, "length");
    for (let i = 0; i < count; i++) {
      const name = resources.get(returned, i);
      const binding = name && added?.binding(name);
      if (!binding)
        return { cause: "foreign local", target: name ?? returned } as const;
      outputs.push(binding);
    }
  }
  let topology: { current: () => boolean; publish: () => void } | undefined;
  function checkMembership() {
    const departing: ReadonlySet<object> = retiring;
    if (repeated)
      return { cause: "conflicting writes", target: repeated } as const;
    for (const target of retiring)
      if (!members.get(target))
        return { cause: "inactive reference", target } as const;
    const invalid =
      round?.check() ??
      changes.check(retiring) ??
      required.releaseConflict(retiring) ??
      added?.checkMembership(
        required,
        retiring,
        (ref) => !!members.value(ref) && !departing.has(ref),
      );
    if (invalid) return invalid;
    // Only a nested topology change can invalidate the selected order.
    if (topology?.current()) return undefined;
    const proposed = graph.change(
      added?.calculations ?? [],
      retiring,
      added?.incoming,
    );
    if (proposed?.cause) return proposed;
    topology = proposed;
    return undefined;
  }
  const invalid = checkMembership();
  if (invalid) return invalid;
  added?.prepare();
  const selection = changes.prepare(round?.check);
  if (selection.cause) return selection;
  const { prepared } = selection;
  function reading(ref: Reading<W, unknown>) {
    return prepared.get(ref) ?? added?.value(ref) ?? members.value(ref);
  }
  let invalidate: (() => void) | undefined;
  return {
    cause: undefined,
    evidence: round?.evidence,
    check() {
      // Every preparation may have changed membership or installed new rules.
      const inactive = checkMembership();
      if (inactive) return inactive;
      for (const [ref, value] of prepared) {
        const conflict = required.checkChange(ref, value, retiring);
        if (conflict) return conflict;
      }
      const invalid = added?.check(required, reading);
      if (invalid) return invalid;
      invalidate = graph.invalidate(
        prepared,
        members.sample,
        retiring,
        round ? undefined : changes.covers,
      );
      return undefined;
    },
    publish() {
      for (const [ref, value] of prepared) members.publish(ref, value);
      added?.publish(members, required);
      topology?.publish();
      if (added) for (const item of added.contributions) graph.submit(item);
      round?.publish();
      invalidate?.();
      for (const target of retiring) members.retire(target);
      return (returned && outputs) as unknown as Bindings<R>;
    },
  } as const;
}
