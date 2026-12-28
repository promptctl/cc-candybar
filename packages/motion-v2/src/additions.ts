import { Portion, type InputAt, type Output } from "./input.js";
import type { Calculation, Destination } from "./dependencies.js";
import type { provision } from "./provision.js";
import {
  Local,
  registry,
  type Query,
  type Reading,
  type Read,
  type Lifetime,
  type Location,
  type Slot,
  type Storage,
  type Reference,
} from "./access.js";
import {
  select,
  type Declarations,
  type Endpoints,
  type Provider,
  type Use,
  type requirements,
} from "./requirements.js";
import type { Operation } from "./description.js";
import { application, type Projection } from "./operation.js";
import { hold, type Description, type Capture } from "./values.js";

export interface Additions<W extends symbol> {
  derive<
    T,
    I,
    const D extends readonly [PropertyKey, ...PropertyKey[]],
    const P extends Readonly<
      Record<NoInfer<D[number]>, InputAt<W, unknown> | undefined>
    >,
  >(
    target: Output<W, T>,
    operation: Operation<I, NoInfer<T>>,
    roles: D,
    provider: P,
    project: NoInfer<Projection<D, P, I>>,
  ): Local<Lifetime<W>>;
  admit<T>(allocate: () => Location<T>): Local<Reference<W, T>>;
  slot<T>(
    description: Description<T>,
    ...policy: Capture<T>
  ): Local<Slot<W, T>>;
  install<T>(
    description: Description<T>,
    ...policy: Capture<T>
  ): Local<Reference<W, T>>;
  bind<
    I,
    O,
    const D extends Declarations,
    const P extends Endpoints<W, NoInfer<D>, true>,
  >(
    operation: Operation<I, O>,
    roles: D,
    provider: Provider<D, P>,
    project: NoInfer<Projection<D, P, I>>,
  ): Local<Query<W, O>>;
  connect<
    const D extends Declarations,
    P extends Endpoints<W, NoInfer<D>, true>,
  >(
    roles: D,
    provider: Provider<D, P>,
  ): Local<Lifetime<W>>;
}

// [LAW:locality-or-seam] Only a proposal installing new members needs a
// namespace, pending storage or a way to return freshly issued bindings.
export function additions<W extends symbol>(
  resources: ReturnType<typeof provision>,
) {
  const names = new Map<object, Lifetime<W>>();
  const pending = registry<W>();
  interface Connection {
    uses: ReadonlyArray<Use<W>>;
    enroll: (release: () => undefined) => void;
  }
  let failure:
    | Extract<ReturnType<typeof select>, { cause: string }>
    | undefined;
  const links: Connection[] = [];
  const calculations: Array<Calculation<W>> = [];
  const requests = new Map<Reading<W, unknown>, () => void>();

  function resolve<R extends Reading<W, unknown>>(input: R | Local<R>) {
    return input instanceof Local ? (names.get(input) as R | undefined) : input;
  }
  function reading(input: Reading<W, unknown> | Local<Reading<W, unknown>>) {
    const ref = resolve(input);
    return ref && { reading: ref };
  }

  function initial<T, R extends Reference<W, T>>(
    value: { ref: R; enroll: (data: Storage<T>) => void },
    description: Description<T>,
    policy: Capture<T>,
  ) {
    const name = new Local<R>();
    const selected = resources.get(description, "initial");
    names.set(name, value.ref);
    requests.set(value.ref, () =>
      value.enroll(
        resources.prepare(description, () => hold(selected, policy[0])),
      ),
    );
    return name;
  }

  // The source can select another row on the next call. Keep only the
  // exact uses resolved here, for both lifetime and evaluation.
  function attach<R extends Lifetime<W>, D extends Declarations>(
    ref: R,
    roles: D,
    provider: Endpoints<W, D, true>,
    enroll: (release: () => undefined, uses: ReadonlyArray<Use<W>>) => void,
  ) {
    const name = new Local<R>();
    names.set(name, ref);
    const selection = select(ref, roles, provider, resources.get, reading);
    if (selection.cause) failure ??= selection;
    else {
      const { uses } = selection;
      links.push({ uses, enroll: (release) => enroll(release, uses) });
    }
    return name;
  }

  const commands: Additions<W> = {
    derive(target, operation, roles, provider, project) {
      const name = new Local<Lifetime<W>>();
      const owner = pending.reserveLink();
      names.set(name, owner.ref);
      const destination = resolve(
        target instanceof Portion ? target.source : target,
      );
      if (!destination) {
        failure ??= { cause: "inactive endpoint", role: "output", target };
        return name;
      }
      const selected = select(
        owner.ref,
        roles,
        provider,
        resources.get,
        (input: InputAt<W, unknown>) => {
          const source = resolve(resources.get(input, "source"));
          if (!source) return undefined;
          return {
            reading: source,
            when: resources.get(input, "when"),
          };
        },
      );
      if (selected.cause) failure ??= selected;
      else {
        const inputs = selected.uses;
        const calculate = application(inputs, operation, project);
        type T = ReturnType<typeof operation>;
        const output: Destination<W> = {
          role: "output",
          owner: owner.ref,
          exclusive: false,
          reading: destination,
          coverage: target instanceof Portion ? target.coverage : undefined,
          assign: (writes, result) =>
            target instanceof Portion
              ? target.write(destination, writes, result as T)
              : writes.set(destination as Reference<W, T>, result as T),
        };
        calculations.push({
          owner: owner.ref,
          inputs,
          outputs: [output],
          evaluate: (sample) => [calculate(sample)],
        });
        links.push({
          uses: [...inputs, output],
          enroll: owner.enroll,
        });
      }
      return name;
    },
    admit<T>(allocate: () => Location<T>) {
      const name = new Local<Reference<W, T>>();
      const value = pending.reserve<T>();
      names.set(name, value.ref);
      requests.set(value.ref, () => {
        const location = resources.acquire(allocate);
        value.enroll(location, location.retire);
      });
      return name;
    },
    slot<T>(description: Description<T>, ...policy: Capture<T>) {
      return initial(pending.slot<T>(), description, policy);
    },
    install<T>(description: Description<T>, ...policy: Capture<T>) {
      return initial(pending.reserve<T>(), description, policy);
    },
    connect(roles, provider) {
      const owner = pending.reserveLink();
      return attach(owner.ref, roles, provider, owner.enroll);
    },
    bind(operation, roles, provider, project) {
      const query = pending.reserveQuery<ReturnType<typeof operation>>();
      return attach(query.ref, roles, provider, (retire, uses) =>
        query.enroll(retire, application(uses, operation, project)),
      );
    },
  };
  return {
    commands,
    calculations,
    binding: (name: Local<Lifetime<W>>) => names.get(name),
    value: pending.value,
    checkMembership(
      required: ReturnType<typeof requirements<W>>,
      retiring: ReadonlySet<Lifetime<W>>,
      survives: (reading: Reading<W, unknown>) => boolean,
    ) {
      if (failure) return failure;
      for (const { uses } of links)
        for (const { reading, role } of uses)
          if (!requests.has(reading) && !survives(reading))
            return {
              cause: "inactive endpoint",
              target: reading,
              role,
            } as const;
      return required.capacityConflict(links, retiring);
    },
    prepare() {
      for (const create of requests.values()) create();
    },
    check(
      required: ReturnType<typeof requirements<W>>,
      reading: (ref: Reading<W, unknown>) => Read<unknown> | undefined,
    ) {
      for (const link of links) {
        const conflict = required.checkConnection(link.uses, reading);
        if (conflict) return conflict;
      }
      return undefined;
    },
    publish(
      members: ReturnType<typeof registry<W>>,
      required: ReturnType<typeof requirements<W>>,
    ) {
      for (const { enroll, uses } of links) enroll(required.retain(uses));
      pending.publishInto(members);
    },
  };
}
