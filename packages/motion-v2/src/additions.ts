import {
  inbox,
  reduction,
  submitted,
  type Contribution,
  type Supply,
} from "./contribution.js";
import type { Receiver } from "./description.js";
import { Portion, type Output } from "./output.js";
import { selection, type InputAt } from "./input.js";
import type { Calculation, Dependency, Rule } from "./order.js";
import type { Step, Interval } from "./description.js";
import {
  history,
  periodic,
  type Activity,
  type Evolution,
} from "./evolution.js";
import type { provision } from "./provision.js";
import {
  Local,
  registry,
  type Inlet,
  type Receiving,
  type Identity,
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
import { application, projection, type Projection } from "./operation.js";
import { hold, type Description, type Capture } from "./values.js";

// A joint operation chooses one fixed output layout. The operation and
// its destinations cannot independently choose arms of a tuple union.
type Alternative<T, Whole = T> = T extends unknown
  ? [Whole] extends [T]
    ? false
    : true
  : never;
type Layout<W extends symbol, T extends readonly unknown[]> = {
  readonly [K in keyof T]: Output<W, T[K]>;
} & (number extends T["length"]
  ? never
  : true extends Alternative<T> | Alternative<T["length"]>
    ? never
    : unknown);
export interface EvolutionEdit<W extends symbol> {
  receive<const T extends readonly [unknown, ...unknown[]], Q, R, S>(
    targets: Layout<W, T>,
    receiver: Receiver<Q, R>,
    rule: Evolution<S, NoInfer<R> | undefined, NoInfer<T>>,
  ): Local<Receiving<W, Q>>;
  submit<Q>(
    to: Receiving<W, Q> | Local<Receiving<W, Q>>,
    source: string,
    amount: NoInfer<Q>,
    ...policy: Capture<NoInfer<Q>>
  ): undefined;
  contribute<
    Q,
    I,
    const D extends readonly [PropertyKey, ...PropertyKey[]],
    const P extends Readonly<
      Record<NoInfer<D[number]>, InputAt<W, unknown> | undefined>
    >,
  >(
    to: Receiving<W, Q> | Local<Receiving<W, Q>>,
    supply: Supply<NoInfer<Q>>,
    operation: Operation<I, NoInfer<Q>>,
    roles: D,
    provider: P,
    project: NoInfer<Projection<D, P, I>>,
    ...policy: Capture<NoInfer<Q>>
  ): Local<Lifetime<W>>;
  onInterval(operation: Operation<Interval, Activity>): Local<Lifetime<W>>;
  evolve<
    const T extends readonly [unknown, ...unknown[]],
    S,
    I,
    const D extends readonly [PropertyKey, ...PropertyKey[]],
    const P extends Readonly<
      Record<NoInfer<D[number]>, InputAt<W, unknown> | undefined>
    >,
  >(
    targets: Layout<W, T>,
    rule: Evolution<S, I, NoInfer<T>>,
    roles: D,
    provider: P,
    project: NoInfer<Projection<D, P, I>>,
  ): Local<Lifetime<W>>;
}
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
  solve<
    const T extends readonly [unknown, ...unknown[]],
    I,
    const D extends readonly [PropertyKey, ...PropertyKey[]],
    const P extends Readonly<
      Record<NoInfer<D[number]>, InputAt<W, unknown> | undefined>
    >,
  >(
    targets: Layout<W, T>,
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
  step: Step | undefined,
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
  const incoming: Array<{ to: Lifetime<W>; capture: () => Contribution<W> }> =
    [];
  const contributions: Array<Contribution<W>> = [];
  const requests = new Map<Reading<W, unknown>, () => void>();

  function resolve<R extends Identity<W>>(input: R | Local<R>) {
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
  function attach<
    R extends Lifetime<W>,
    E extends object,
    Extra extends { reading: Reading<W, unknown> },
  >(
    ref: R,
    roles: Declarations | undefined,
    provider: object,
    endpoint: (input: E) => Extra | undefined,
    connection: (uses: ReadonlyArray<Use<W> & Extra>) => Connection | undefined,
  ) {
    const name = new Local<R>();
    names.set(name, ref);
    const selected = roles
      ? select(ref, roles, provider, resources.get, endpoint)
      : { uses: [], cause: undefined };
    if (selected.cause) failure ??= selected;
    else {
      const link = connection(selected.uses);
      if (link) links.push(link);
    }
    return name;
  }

  function timed(input: InputAt<W, unknown>) {
    const entry = resources.get(input, selection);
    if (!entry) return undefined;
    const { source, select, same } = entry;
    const use = reading(source);
    return use && { ...use, when: resources.get(input, "when"), select, same };
  }

  function calculation<
    T extends readonly [unknown, ...unknown[]],
    Capability = unknown,
  >(
    targets: Layout<W, T>,
    roles: Declarations | undefined,
    provider: object,
    build: (
      inputs: ReadonlyArray<Dependency<W>>,
      owner: Lifetime<W>,
    ) => Rule<W>,
  ) {
    const owner = pending.reserveLink<Capability>();
    return attach(owner.ref, roles, provider, timed, (inputs) => {
      const outputs = [];
      const count = resources.get<readonly unknown[], "length">(
        targets,
        "length",
      );
      if (!count) {
        failure ??= {
          cause: "missing role",
          role: "output",
          target: targets,
        };
        return undefined;
      }
      for (let i = 0; i < count; i++) {
        const target = resources.get(targets, i);
        const output =
          target && Portion.destination(target, owner.ref, resolve);
        if (!output) {
          failure ??= {
            cause: "inactive endpoint",
            role: i,
            target: target ?? targets,
          };
          return undefined;
        }
        outputs.push(output);
      }
      calculations.push({
        owner: owner.ref,
        inputs,
        outputs,
        rule: build(inputs, owner.ref),
      });
      return { uses: [...inputs, ...outputs], enroll: owner.enroll };
    });
  }

  const commands: Additions<W> & EvolutionEdit<W> = {
    derive(target, operation, roles, provider, project) {
      return commands.solve(
        [target],
        (input: Parameters<typeof operation>[0]) => [operation(input)] as const,
        roles,
        provider,
        project,
      );
    },
    solve(targets, operation, roles, provider, project) {
      return calculation(targets, roles, provider, (inputs) => ({
        evaluate: application(inputs, operation, project),
      }));
    },
    receive<const T extends readonly [unknown, ...unknown[]], Q, R, S>(
      targets: Layout<W, T>,
      receiver: Receiver<Q, R>,
      rule: Evolution<S, R | undefined, T>,
    ) {
      return calculation<T, Inlet<Q>>(
        targets,
        undefined,
        receiver,
        (_inputs, owner) => {
          const receive = reduction(receiver);
          const installed = history(
            owner,
            rule,
            resources.checkActive,
            (_sample, _check, batch) => receive(batch),
          );
          return Object.assign(installed, { receiving: inbox<W>() });
        },
      );
    },
    submit(to, source, amount, ...policy) {
      const ref = resolve(to);
      if (!ref) {
        failure ??= {
          cause: "inactive endpoint",
          target: to,
          role: "receiver",
        };
        return;
      }
      incoming.push({
        to: ref,
        capture: () => submitted(ref, source, amount, policy),
      });
    },
    contribute(to, supply, operation, roles, provider, project, ...policy) {
      const owner = pending.reserveLink();
      return attach(owner.ref, roles, provider, timed, (inputs) => {
        const target = resolve(to);
        if (!target) {
          failure ??= {
            cause: "inactive endpoint",
            target: to,
            role: "receiver",
          };
          return undefined;
        }
        const run = application(inputs, operation, project);
        const source = resources.get(supply, "source"),
          decide = resources.get(supply, "decide");
        calculations.push({
          owner: owner.ref,
          inputs,
          outputs: [],
          rule: {
            to: target,
            needs: [],
            send(sample, check) {
              const result = run(sample, check);
              check();
              const decision = Reflect.apply(decide, supply, [result]);
              check();
              if (decision === "wait") return { needs: [] };
              return {
                offer: submitted(target, source, result, policy),
                needs:
                  decision === "repeat"
                    ? [{ kind: "advance", cause: source }]
                    : [],
              };
            },
          },
        });
        return { uses: inputs, enroll: owner.enroll };
      });
    },
    onInterval(operation) {
      const owner = pending.reserveLink();
      const name = new Local<Lifetime<W>>();
      names.set(name, owner.ref);
      links.push({ uses: [], enroll: owner.enroll });
      calculations.push({
        owner: owner.ref,
        inputs: [],
        outputs: [],
        rule: periodic(operation),
      });
      return name;
    },
    evolve(targets, rule, roles, provider, project) {
      return calculation(targets, roles, provider, (inputs, owner) =>
        history(
          owner,
          rule,
          resources.checkActive,
          projection(inputs, project),
        ),
      );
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
      return attach(owner.ref, roles, provider, reading, (uses) => ({
        uses,
        enroll: owner.enroll,
      }));
    },
    bind(operation, roles, provider, project) {
      const query = pending.reserveQuery<ReturnType<typeof operation>>();
      return attach(query.ref, roles, provider, reading, (uses) => ({
        uses,
        enroll: (retire) =>
          query.enroll(retire, application(uses, operation, project)),
      }));
    },
  };
  return {
    commands,
    calculations,
    incoming,
    contributions,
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
      for (const { rule, owner } of calculations)
        if ("evolve" in rule)
          resources.prepare(owner, () => {
            if (!step) throw Error("expected a timed world");
            rule.initialize?.(step, resources.checkActive);
          });
      for (const create of requests.values()) create();
      for (const { to, capture } of incoming)
        contributions.push(resources.prepare(to, capture));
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
