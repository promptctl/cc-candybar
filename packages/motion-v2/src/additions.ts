import {
  inbox,
  afterEditNeeds,
  afterOutputs,
  isIssuedViews,
  sender,
  reduction,
  submitted,
  type Port,
  type Route,
  type Contribution,
  type Incoming,
  type Supply,
  type SupplyProjection,
} from "./contribution.js";
import { Refusal, type provision } from "./provision.js";
import { Unsupported, type Seed } from "./continuation.js";
import type { Receiver, SubmissionKey } from "./description.js";
import { Portion, type Destination } from "./output.js";
import { resolveInput, type InputAt } from "./input.js";
import type { Calculation, Dependency, Rule } from "./order.js";
import { captureNeeds, resolveNeeds, type Demand, type Need } from "./needs.js";
import {
  checkDeadline,
  source,
  type Appointment,
  type Request,
  type Timing,
} from "./schedule.js";
import { tickValue, type Interval, type Tick } from "./description.js";
import {
  history,
  eventPayload,
  periodic,
  type Activity,
  type Evolution,
} from "./evolution.js";

import {
  Local,
  bindInput,
  receivingOwner,
  registry,
  type Inlet,
  type Emits,
  type Events,
  type Produces,
  type Identity,
  type Reading,
  type Read,
  type Lifetime,
  type Location,
  type Storage,
  type Prepared,
  type Retained,
  type Reference,
} from "./access.js";
import {
  select,
  type Declarations,
  type Use,
  type requirements,
} from "./requirements.js";
import type { Operation } from "./description.js";
import {
  application,
  projection,
  readings,
  type Inputs,
  type Projection,
} from "./operation.js";
import {
  hold,
  type Description,
  type Retention,
  type Capture,
  type Scalar,
} from "./values.js";

import { admitStamped, type StampedAdmission } from "./declaration.js";
import type {
  Additions,
  EvolutionEdit,
  MaterialEdit,
  Layout,
  Roles,
  Role,
  Sources,
  Integration,
  Selection,
  Bindings,
} from "./declaration.js";
// Only resolved inputs and their operations can outlive the declaration.
// Keep draft allocation lists and unrelated providers out of durable closures.
function single<I, T>(operation: Operation<I, T>) {
  return (input: I) => [operation(input)] as const;
}
function reduced<R>(reduce: (batch: readonly unknown[]) => R) {
  return (_sample: unknown, _check: unknown, batch: readonly unknown[]) =>
    reduce(batch);
}
function combined<W extends symbol, A extends unknown[], R, I>(
  inputs: ReadonlyArray<Dependency<W>>,
  reduce: (batch: readonly unknown[]) => R,
  project: (amount: R, ...args: A) => I,
) {
  const select = readings<Dependency<W>, A>(inputs);
  return (
    sample: Parameters<typeof select>[0],
    check: () => void,
    batch: readonly unknown[],
  ) => {
    const amount = reduce(batch);
    check();
    return project(amount, ...select(sample, check));
  };
}
function consequence<W extends symbol, S, I, D>(
  owner: Lifetime<W>,
  integration: ReturnType<typeof history<S, I, D, Dependency<W>>>,
  resolve: (
    decision: D,
    draft: MaterialEdit<W>,
    owner: Lifetime<W>,
  ) => Selection<W>,
  policy: Capture<D>,
): Rule<W> {
  return {
    needs: [],
    initialNeeds: integration.initialNeeds,
    initialize: integration.initialize,
    snapshot: integration.snapshot,
    evolve(sample, check, interval, batch) {
      const { output, ...prepared } = integration.evolve(
        sample,
        check,
        interval,
        batch,
      );
      check();
      const decision = policy[0] ? policy[0](output) : output;
      return {
        ...prepared,
        output: [],
        resolve: (draft) => resolve(decision, draft, owner),
      };
    },
  };
}

// [LAW:locality-or-seam] Only a proposal installing new members needs a
// namespace, pending storage or a way to return freshly issued bindings.
export function additions<W extends symbol>(
  resources: ReturnType<typeof provision>,
  timing: Timing<W> | undefined,
  interval: Interval | undefined,
  seed?: Seed<W>,
) {
  const step = timing?.step;
  const deadlines: Array<Request<W>> = [];
  const names = new Map<object, Lifetime<W>>();
  const pending = registry<W>();
  interface Connection {
    uses: ReadonlyArray<Use<W>>;
    enroll: (release: Retained<W>) => void;
  }
  let failure:
    | Extract<ReturnType<typeof select>, { cause: string }>
    | undefined;
  const links: Array<Connection & { owner: Lifetime<W> }> = [];
  const calculations: Array<Calculation<W>> = [];
  const incoming: Array<Incoming<W>> = [];
  const contributions: Array<Contribution<W>> = [];
  let restored: Map<object, Prepared<unknown>> | undefined;
  const requests = new Map<Reading<W, unknown>, () => void>();

  function resolve<R extends Identity<W>>(input: R | Local<R>) {
    return input instanceof Local
      ? ((names.get(input) ?? bindInput(input, names)) as R | undefined)
      : input;
  }
  function reading(input: Reading<W, unknown> | Local<Reading<W, unknown>>) {
    const ref = resolve(input);
    return ref && { reading: ref };
  }

  function initial<T, R extends Reference<W, T>>(
    value: { ref: R; enroll: (data: Storage<T>) => void },
    description: Description<T>,
    policy: Retention<T>,
  ) {
    const name = new Local<R>();
    const selected = seed ? undefined : resources.get(description, "initial");
    names.set(name, value.ref);
    requests.set(value.ref, () =>
      value.enroll(
        resources.prepare(seed ? value.ref : description, () => {
          const storage = hold(
            seed ? seed.value(value.ref) : (selected as T),
            policy[0],
          );
          if (seed && !storage.copy)
            throw new Unsupported(value.ref, "missing exact capture");
          return storage;
        }),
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
      if (link) links.push({ ...link, owner: ref });
    }
    return name;
  }

  function timed(input: InputAt<W, unknown>) {
    return resolveInput(input, resolve, resources.get);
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
      outputs: ReadonlyArray<Destination<W>>,
    ) => Rule<W>,
  ) {
    const owner = pending.reserveLink<Capability>();
    return attach(owner.ref, roles, provider, timed, (inputs) => {
      const outputs: Array<Destination<W>> = [];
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
      const rule = resources.prepare(owner.ref, () =>
        build(inputs, owner.ref, outputs),
      );
      calculations.push({ owner: owner.ref, inputs, outputs, rule });
      return {
        uses: [...inputs, ...outputs],
        enroll: (release) =>
          owner.enroll(release, "evolve" in rule ? "producer" : "link"),
      };
    });
  }

  function computed<Q, I, const D extends Roles, const P extends Sources<W, D>>(
    route: { single: Port<W, Q>; onChange?: true } | { pair: Route<W, Q> },
    supply: Supply<Q>,
    operation: Operation<I, Iterable<Q>>,
    roles: D,
    provider: P,
    project: SupplyProjection<Inputs<D, P>, I>,
    ...policy: Capture<Q>
  ) {
    const owner = pending.reserveLink();
    return attach(owner.ref, roles, provider, timed, (inputs) => {
      const target =
        "single" in route
          ? resolve(route.single)
          : resolve(resources.get(route.pair, "to"));
      const from =
        "pair" in route
          ? resolve(resources.get(route.pair, "from"))
          : undefined;
      if (!target || ("pair" in route && !from)) {
        failure ??= {
          cause: "inactive endpoint",
          target: "pair" in route ? route.pair : route.single,
          role: "receiver",
        };
        return undefined;
      }
      const select = readings<Dependency<W>, Inputs<D, P>>(inputs);
      const onChange = "single" in route && route.onChange;
      if (onChange && !inputs.length)
        throw Error("initial contribution demand requires an input");
      calculations.push({
        owner: owner.ref,
        inputs,
        outputs: [],
        rule: Object.assign(
          sender(
            { to: target, from },
            supply,
            select,
            project,
            operation,
            policy,
            resources.get,
          ),
          onChange
            ? {
                initialNeeds: inputs.map(({ role }) => ({
                  kind: "change" as const,
                  input: role,
                  cause: "Contribution input",
                })),
              }
            : {},
        ),
      });
      return { uses: inputs, enroll: owner.enroll };
    });
  }

  function scheduleRequest<C = unknown>(
    tick: Tick,
    cause: string,
    build: (when: Appointment<W>) => Request<W> | undefined,
  ) {
    const owner = pending.reserveLink<C>();
    const name = new Local<typeof owner.ref>();
    names.set(name, owner.ref);
    if (!timing)
      return resources.prepare(owner.ref, () => {
        throw Error("expected a timed world");
      });
    const at = resources.prepare(owner.ref, () =>
      tickValue(tick, resources.get),
    );
    const request = build({ owner: owner.ref, tick: at, cause });
    if (request) {
      deadlines.push(request);
      links.push({
        owner: owner.ref,
        uses: "reading" in request ? [request] : [],
        enroll: (release) =>
          owner.enroll(
            {
              uses: release.uses,
              retire: timing.pending.add(
                request,
                release.retire,
                seed?.position(owner.ref),
              ),
            },
            request.kind === "event" ? "producer" : "link",
          ),
      });
    }
    return name;
  }
  function destination<R extends Lifetime<W>>(target: R | Local<R>) {
    const ref = resolve(target);
    if (!ref)
      failure ??= { cause: "inactive endpoint", role: "target", target };
    return ref;
  }
  function scheduledUpdate(kind: "input" | "source"): EvolutionEdit<W>["at"] {
    return (tick, cause, target, update) =>
      scheduleRequest(tick, cause, (when) => {
        const ref = destination(target);
        return ref && source(when, kind, ref, update);
      });
  }
  const releases: Array<Lifetime<W>> = [];
  function admit<T, Next = T>(
    allocate: () => Location<T, Next>,
    onRetired?: (revision: number) => void,
  ) {
    const name = new Local<Reference<W, T, Next>>();
    const value = pending.reserve<T, Next>();
    names.set(name, value.ref);
    requests.set(value.ref, () => {
      const location = resources.acquire(allocate, seed && value.ref);
      if (seed) {
        const copy = resources.prepare(value.ref, () => location.continuation);
        if (!copy)
          throw new Unsupported(
            value.ref,
            "external storage has no exact continuation",
          );
        const saved = seed.value<T>(value.ref);
        const staged = resources.write(
          value.ref,
          () => location.prepare(copy.exact(saved)),
          () => true,
        );
        if (!staged) throw new Unsupported(value.ref, "missing restored value");
        (restored ??= new Map()).set(value.ref, staged);
      }
      value.enroll(location, location.retire, onRetired);
    });
    return name;
  }
  const commands: Additions<W> & EvolutionEdit<W> & StampedAdmission<W> = {
    at: scheduledUpdate("source"),
    queue: scheduledUpdate("input"),
    emitAt<const E extends Scalar>(tick: Tick, cause: string, payload: E) {
      return scheduleRequest<Emits<E>>(tick, cause, (when) => ({
        ...when,
        kind: "event",
        payload: resources.prepare(when.owner, () => eventPayload(payload)),
      }));
    },
    queueRelease(tick, cause, target) {
      return scheduleRequest(tick, cause, (when) => {
        const ref = destination(target);
        if (!ref) return undefined;
        const owner = receivingOwner(ref);
        if (!seed && !(target instanceof Local)) releases.push(owner);
        return { ...when, kind: "release", target: owner };
      });
    },
    derive(target, operation, roles, provider, project) {
      return commands.solve(
        [target],
        single(operation),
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
    receive<
      const T extends readonly [unknown, ...unknown[]],
      Q,
      R,
      S,
      I,
      const D extends Roles,
      const P extends Sources<W, D>,
      const E extends Scalar,
    >(
      targets: Layout<W, T>,
      receiver: Receiver<Q, R, NoInfer<T>>,
      ...integration: Integration<S, NoInfer<R>, I, NoInfer<T>, D, P, E>
    ) {
      return calculation<T, Inlet<Q> & Emits<E>>(
        targets,
        integration.length === 1 ? undefined : integration[0],
        integration[1] ?? receiver,
        (inputs, owner, outputs) => {
          const editedNeeds = resources.get(
            receiver as typeof receiver & {
              readonly [afterEditNeeds]?: (value: T[number]) => readonly Need[];
            },
            afterEditNeeds,
          );
          const outputNeeds = isIssuedViews(receiver, resources.get)
            ? resources.get(
                receiver as typeof receiver & {
                  readonly [afterOutputs]?: (
                    values: readonly unknown[],
                  ) => readonly Need[];
                },
                afterOutputs,
              )
            : undefined;
          if (editedNeeds && outputNeeds)
            throw Error("conflicting edited work policies");
          if (editedNeeds && (outputs.length !== 1 || outputs[0]?.coverage))
            throw Error("edited work requires one whole output");
          if (outputNeeds && outputs.some((output) => output.coverage))
            throw Error("edited work requires whole outputs");
          const reduce = reduction(receiver);
          const installed =
            integration.length === 1
              ? history(
                  owner,
                  integration[0],
                  resources.checkActive,
                  !!seed,
                  reduced(reduce),
                  outputs.some((output) => output.recordsLoads),
                )
              : history<S, I, T, Dependency<W>>(
                  owner,
                  integration[3],
                  resources.checkActive,
                  !!seed,
                  combined<W, Inputs<D, P>, R | undefined, I>(
                    inputs,
                    reduce,
                    integration[2],
                  ),
                  outputs.some((output) => output.recordsLoads),
                );
          return Object.assign(installed, {
            receiving: inbox<W, Q, T>(owner, receiver, outputs, resources.get),
            editedNeeds: outputNeeds
              ? (values: readonly unknown[]) =>
                  Reflect.apply(outputNeeds, receiver, [values])
              : editedNeeds &&
                ((values: readonly unknown[]) =>
                  Reflect.apply(editedNeeds, receiver, [values[0]])),
          });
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
        capture: () => submitted({ to: ref }, source, amount, policy),
      });
    },
    contribute(to, supply, operation, roles, provider, project, ...policy) {
      return computed(
        { single: to },
        supply,
        single(operation),
        roles,
        provider,
        project,
        ...policy,
      );
    },
    contributeOnChange(
      to,
      supply,
      operation,
      roles,
      provider,
      project,
      ...policy
    ) {
      return computed(
        { single: to, onChange: true },
        supply,
        single(operation),
        roles,
        provider,
        project,
        ...policy,
      );
    },
    transfer(pair, supply, operation, roles, provider, project, ...policy) {
      return computed(
        { pair },
        supply,
        single(operation),
        roles,
        provider,
        project,
        ...policy,
      );
    },
    transferEach(pair, supply, operation, roles, provider, project, ...policy) {
      return computed(
        { pair },
        supply,
        operation,
        roles,
        provider,
        project,
        ...policy,
      );
    },
    transform<
      S,
      I,
      D,
      const K extends Roles,
      const P extends Sources<W, K>,
      const R extends Selection<W>,
      const E extends Scalar,
    >(
      definition: Evolution<S, I, D, E, Role<K>>,
      roles: K,
      provider: P,
      project: Projection<K, P, I>,
      resolve: (decision: D, draft: MaterialEdit<W>, owner: Lifetime<W>) => R,
      ...policy: Capture<D>
    ) {
      const owner = pending.reserveLink<Produces<Bindings<R>> & Emits<E>>();
      return attach(owner.ref, roles, provider, timed, (inputs) => {
        const integration = history(
          owner.ref,
          definition,
          resources.checkActive,
          !!seed,
          projection(inputs, project),
        );
        const rule = consequence(owner.ref, integration, resolve, policy);
        calculations.push({ owner: owner.ref, inputs, outputs: [], rule });
        return {
          uses: inputs,
          enroll: (release) => owner.enroll(release, "producer"),
        };
      });
    },
    onInterval<const E extends Scalar>(
      operation: Operation<Interval, Activity<E>>,
    ) {
      const owner = pending.reserveLink<Emits<E>>();
      const name = new Local<Lifetime<W> & Events<W, E>>();
      names.set(name, owner.ref);
      links.push({
        owner: owner.ref,
        uses: [],
        enroll: (release) => owner.enroll(release, "producer"),
      });
      calculations.push({
        owner: owner.ref,
        inputs: [],
        outputs: [],
        rule: periodic(operation),
      });
      return name;
    },
    evolve(targets, rule, roles, provider, project) {
      return calculation(
        targets,
        roles.length ? (roles as Roles) : undefined,
        provider,
        (inputs, owner) =>
          history(
            owner,
            rule,
            resources.checkActive,
            !!seed,
            projection(inputs, project),
          ),
      );
    },
    admit(allocate) {
      return admit(allocate);
    },
    [admitStamped]: admit,
    slot<T>(description: Description<T>, ...policy: Retention<T>) {
      return initial(pending.slot<T>(), description, policy);
    },
    install<T>(description: Description<T>, ...policy: Retention<T>) {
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
    binding: (name: Local<Lifetime<W>>) =>
      names.get(name) ?? bindInput(name, names),
    closeNames() {
      seed?.bind(names, calculations);
      names.clear();
    },
    value: pending.value,
    current: (ref: Reading<W, unknown>) =>
      restored?.get(ref) ?? pending.value(ref),
    checkMembership(
      required: ReturnType<typeof requirements<W>>,
      retiring: ReadonlySet<Lifetime<W>>,
      survives: (reading: Reading<W, unknown>) => boolean,
      live: (target: Lifetime<W>) => boolean,
    ) {
      if (failure) return failure;
      for (const target of releases)
        if (!live(target))
          return {
            cause: "inactive endpoint",
            role: "release",
            target,
          } as const;
      if (timing && !seed)
        for (const request of deadlines)
          resources.prepare(request.owner, () =>
            checkDeadline(
              request.tick,
              interval?.end.value ?? timing.tick().value,
            ),
          );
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
      if (seed) {
        if (timing) seed.appointments(deadlines, calculations, timing);
        if (incoming.length)
          throw new Unsupported(incoming, "unexpected submission");
        for (const link of links) seed.connection(link.owner, link.uses);
      }
      for (const { rule, owner } of calculations)
        if (!("evaluate" in rule))
          resources.prepare(owner, () => {
            if (!step) throw Error("expected a timed world");
            const prior = seed?.frontier.steps.get(seed.before(owner));
            if ("initialize" in rule)
              rule.initialize?.(
                step,
                resources.checkActive,
                prior?.kind === "evolution" ? prior.history : undefined,
              );
          });
      if (!seed)
        for (const { rule, owner, inputs } of calculations)
          if ("initialNeeds" in rule && rule.initialNeeds !== undefined)
            resources.prepare(owner, () => {
              const needs = captureNeeds(
                rule.initialNeeds!,
                timing?.tick().value ?? 0,
                resources.checkActive,
              );
              if (
                !timing &&
                needs.some((n) => n.kind === "at" || n.kind === "ending")
              )
                throw Error("expected a timed world");
              (rule as Demand<Dependency<W>>).needs = resolveNeeds(
                inputs,
                needs,
              );
            });
      for (const create of requests.values()) create();
      for (const { to, prepare } of incoming) {
        const item = resources.prepare(to, () =>
          prepare?.(resources.checkActive),
        );
        if (!item)
          return {
            cause: "inactive endpoint",
            target: to,
            role: "receiver",
          } as const;
        contributions.push(item);
      }
      return undefined;
    },
    check(
      required: ReturnType<typeof requirements<W>>,
      reading: (ref: Reading<W, unknown>) => Read<unknown> | undefined,
    ) {
      // Initial needs may have been captured before another provider advanced
      // the clock. A past deadline cannot be enrolled in the live schedule.
      if (timing && !seed)
        for (const { rule, owner } of calculations)
          if ("initialNeeds" in rule && rule.initialNeeds !== undefined)
            resources.prepare(owner, () => {
              const now = interval?.end.value ?? timing.tick().value;
              for (const need of rule.needs)
                if (need.kind === "at" || need.kind === "ending")
                  checkDeadline(need.tick.value, now);
            });
      // The interval publishes consumption before it submits a
      // consequence. An ordinary edit adds to the outstanding batch.
      let keys: Map<Lifetime<W>, Set<SubmissionKey>> | undefined;
      for (const request of incoming)
        request.validate?.(reading, (key, pending) => {
          const { to } = request;
          let reserved = keys?.get(to);
          if ((pending && !interval) || reserved?.has(key))
            throw new Refusal(to, Error("conflicting submissions"));
          if (!reserved) (keys ??= new Map()).set(to, (reserved = new Set()));
          reserved.add(key);
        });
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
      if (restored) for (const staged of restored.values()) staged.publish();
      pending.publishInto(members);
    },
  };
}
