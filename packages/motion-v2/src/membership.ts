import type { CycleEdge } from "./order.js";
import { dependencies } from "./dependencies.js";
import { provision, Refusal } from "./provision.js";
import {
  registry,
  type Lifetime,
  type Location,
  type Reading,
  type Reference,
  type Query,
  type Local,
} from "./access.js";
import {
  requirements,
  type Declarations,
  type Endpoints,
  type Provider,
} from "./requirements.js";
import type { Operation } from "./description.js";
import type { Projection } from "./operation.js";
import { proposal, type Edit, type Bindings, type Selection } from "./edit.js";
import type { Description, Capture } from "./values.js";

type Busy =
  | "calculation in progress"
  | "checking requirements"
  | "publication in progress"
  | "provider read in progress";

export type Outcome<T> =
  | {
      readonly accepted: false;
      readonly cause: "competing writers";
      readonly revision: number;
      readonly target: object;
      readonly owners: readonly [object, object];
    }
  | {
      readonly accepted: false;
      readonly cause: "current dependency cycle";
      readonly revision: number;
      readonly target: object;
      readonly cycle: readonly CycleEdge[];
    }
  | {
      readonly accepted: false;
      readonly cause: "provider refused";
      readonly target: object;
      readonly error: unknown;
      readonly revision: number;
    }
  | { readonly accepted: true; readonly result: T; readonly revision: number }
  | {
      readonly accepted: false;
      readonly target: object;
      readonly cause:
        | "disposed world"
        | "inactive reference"
        | "foreign local"
        | "conflicting writes"
        | "stale calculation"
        | Busy;
      readonly revision: number;
    }
  | {
      readonly accepted: false;
      readonly target: object;
      readonly role: PropertyKey;
      readonly cause:
        | "missing producer"
        | "slot occupied"
        | "not a slot"
        | "missing role"
        | "missing endpoint"
        | "inactive endpoint"
        | "required endpoint"
        | "incompatible endpoint"
        | "duplicate role";
      readonly revision: number;
    };

// [LAW:single-enforcer] The scope distinguishes worlds statically. Actual authority
// is the exact reference enrolled in this world's current membership.
export function createWorld<W extends symbol>(_scope: W) {
  const members = registry<W>();
  const required = requirements<W>();
  const graph = dependencies<W>();
  let revision = 0;
  let disposed = false;
  const interrupted = Symbol("disposed during preparation");
  let busy: Busy | undefined;

  function exclusive<T>(cause: Busy, perform: () => T): T {
    const previous = busy;
    busy = cause;
    try {
      return perform();
    } finally {
      busy = previous;
    }
  }

  function ended(target: object) {
    return {
      accepted: false,
      cause: "disposed world",
      target,
      revision,
    } as const;
  }
  function access<T>(target: object, use: () => Outcome<T>): Outcome<T> {
    if (disposed) return ended(target);
    if (busy)
      return {
        accepted: false,
        target,
        revision,
        cause: busy,
      };
    return use();
  }

  function accepted<T>(result: T, at = revision): Outcome<T> {
    return { accepted: true, revision: at, result };
  }
  function resolve<Use, R>(
    target: object,
    stored: Use | undefined,
    use: (stored: Use) => Outcome<R>,
  ): Outcome<R> {
    return access<R>(target, () => {
      if (!stored)
        return {
          accepted: false,
          target,
          revision,
          cause: "inactive reference",
        };
      return use(stored);
    });
  }
  // Capture can publish an independent edit. Stamp all observations before
  // handing any selected input to the application.
  function observe<Input, T>(
    target: object,
    source: Input | undefined,
    read: (value: Input) => T,
  ) {
    const at = revision;
    return resolve(target, source, (value) => accepted(read(value), at));
  }

  // [LAW:single-enforcer] A provider may trigger edits during preparation.
  // A published change must become visible as one complete revision.
  function commit<T>(publish: () => T) {
    return exclusive("publication in progress", () => {
      const result = publish();
      revision++;
      return accepted(result);
    });
  }

  function change<const R extends Selection<W>>(
    target: object,
    describe: ((edit: Edit<W>) => R) | undefined,
  ): Outcome<Bindings<R>> {
    return access<Bindings<R>>(target, () => {
      const resources = provision(
        () => {
          if (disposed) throw interrupted;
        },
        (action) => exclusive("publication in progress", action),
        (action) => exclusive("provider read in progress", action),
      );
      try {
        const plan = proposal<W, R>(
          members,
          required,
          graph,
          resources,
          describe,
        );
        if (disposed) return ended(target);
        if (plan.cause) return { accepted: false, ...plan, revision };
        const conflict = exclusive("checking requirements", plan.check);
        if (conflict) return { accepted: false, ...conflict, revision };
        resources.accept();
        return commit(plan.publish);
      } catch (error) {
        if (disposed || error === interrupted) return ended(target);
        if (!(error instanceof Refusal)) throw error;
        return {
          accepted: false,
          cause: "provider refused",
          target: error.target,
          error: error.error,
          revision,
        };
      } finally {
        resources.rollback();
      }
    });
  }

  function one<T extends Lifetime<W>>(
    target: object,
    add: (edit: Edit<W>) => Local<T>,
  ): Outcome<T> {
    const changed = change(target, (d) => [add(d)] as const);
    return changed.accepted ? accepted(changed.result[0]) : changed;
  }

  function edit(describe: (draft: Edit<W>) => undefined): Outcome<undefined>;
  function edit<const R extends ReadonlyArray<Local<Lifetime<W>>>>(
    describe: (draft: Edit<W>) => R,
  ): Outcome<Bindings<R>>;
  function edit(describe: (draft: Edit<W>) => Selection<W>): Outcome<unknown> {
    return change(describe, describe);
  }

  function dispose(): Outcome<undefined> {
    return access(dispose, () =>
      commit(() => {
        disposed = true;
        graph.dispose();
        members.dispose();
        return undefined;
      }),
    );
  }

  let calculating = false;
  function calculate(): Outcome<undefined> {
    if (calculating)
      return {
        accepted: false,
        cause: "calculation in progress",
        target: calculate,
        revision,
      };
    if (!graph.pending) return access(calculate, () => accepted(undefined));
    calculating = true;
    try {
      return change<undefined>(calculate, undefined);
    } finally {
      calculating = false;
    }
  }
  return {
    calculate,
    get needsCalculation() {
      return graph.pending;
    },
    dispose,
    get revision() {
      return revision;
    },

    slot<T>(description: Description<T>, ...policy: Capture<T>) {
      return one(description, (draft) => draft.slot(description, ...policy));
    },

    install<T>(description: Description<T>, ...policy: Capture<T>) {
      return one(description, (draft) => draft.install(description, ...policy));
    },

    admit<T>(allocate: () => Location<T>) {
      return one(allocate, (draft) => draft.admit(allocate));
    },

    read<T>(target: Reading<W, T>) {
      return observe(target, members.value(target), (stored) => stored.read());
    },

    set<T>(target: Reference<W, T>, next: NoInfer<T>) {
      return change(target, (edit) => edit.set(target, next));
    },

    edit,

    bind<
      I,
      O,
      const D extends Declarations,
      const P extends Endpoints<W, NoInfer<D>>,
    >(
      operation: Operation<I, O>,
      roles: D,
      provider: Provider<D, P>,
      project: NoInfer<Projection<D, P, I>>,
    ): Outcome<Query<W, O>> {
      return one(provider, (draft) =>
        draft.bind(operation, roles, provider, project),
      );
    },

    evaluate<T>(query: Query<W, T>) {
      return observe(query, members.query(query), (evaluate) =>
        evaluate(members.sample),
      );
    },

    connect<const D extends Declarations, P extends Endpoints<W, NoInfer<D>>>(
      roles: D,
      provider: Provider<D, P>,
    ): Outcome<Lifetime<W>> {
      return one(provider, (draft) => draft.connect(roles, provider));
    },

    withdraw(target: Lifetime<W>) {
      return change(target, (draft) => draft.withdraw(target));
    },

    replace<U>(
      target: Lifetime<W>,
      replacement: Description<U>,
      ...policy: Capture<U>
    ) {
      // A single replacement already has its complete withdrawal set.
      // In a grouped edit a later withdrawal can release the same target.
      return resolve<unknown, Reference<W, U>>(
        target,
        members.get(target),
        () => {
          const conflict = required.releaseConflict(new Set([target]));
          if (conflict) return { accepted: false, ...conflict, revision };
          return one(target, (draft) =>
            draft.replace(target, replacement, ...policy),
          );
        },
      );
    },
  };
}
