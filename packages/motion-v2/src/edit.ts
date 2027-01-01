import { completed } from "./operation.js";
import { prepareFrontier, type Resumed } from "./frontier.js";
import type { Seed } from "./continuation.js";
import type { Due } from "./work.js";
import { material } from "./material.js";
import type { dependencies } from "./dependencies.js";
import { Refusal, type provision } from "./provision.js";
import {
  inputRoute,
  receivingOwner,
  type registry,
  type Lifetime,
  type Reading,
} from "./access.js";
import type { Timing, Request } from "./schedule.js";
import type { Interval } from "./description.js";
import { additions } from "./additions.js";
import {
  admitStamped,
  useReading,
  useReceiver,
  useTime,
  type Edit,
  type EvolutionEdit,
  type TimedEdit,
  type Selection,
  type Bindings,
  type MaterialEdit,
} from "./declaration.js";
import type { requirements } from "./requirements.js";
import { writes } from "./writes.js";
export type { Edit, TimedEdit, Selection, Bindings } from "./declaration.js";

// [LAW:locality-or-seam] Names and their proposed authorities live together
// until acceptance. Only explicitly returned positions cross that boundary.
export function proposal<W extends symbol, const R extends Selection<W>>(
  members: ReturnType<typeof registry<W>>,
  required: ReturnType<typeof requirements<W>>,
  graph: ReturnType<typeof dependencies<W>>,
  resources: ReturnType<typeof provision>,
  describe: ((draft: TimedEdit<W>) => R) | Request<W> | undefined,
  timing: Timing<W> | undefined,
  interval: Interval | undefined,
  seed?: Seed<W>,
) {
  const due: Array<Due<W>> = [];
  const retiring = new Set<Lifetime<W>>();
  let removedBy: Map<Lifetime<W>, Lifetime<W>> | undefined;
  let repeated: Lifetime<W> | undefined;
  let inputChecks: Array<() => undefined> | undefined;
  function checkInputs() {
    if (inputChecks) for (const check of inputChecks) check();
  }
  const changes = writes(members, resources.checkActive, resources);
  let added = seed
    ? additions<W>(resources, timing, interval, seed)
    : undefined;
  function declaration(
    guard: () => void,
    scope?: { owner: Lifetime<W>; withdrawals: Set<object> },
  ) {
    function adding() {
      guard();
      return (added ??= additions<W>(resources, timing, interval)).commands;
    }

    function withdraw(target: Lifetime<W>): undefined {
      guard();
      target = receivingOwner(target);
      if (scope) {
        scope.withdrawals.add(target);
        (removedBy ??= new Map()).set(target, scope.owner);
      }
      if (retiring.has(target)) repeated = target;
      retiring.add(target);
    }

    const draft: Edit<W> &
      EvolutionEdit<W> &
      Pick<TimedEdit<W>, typeof useTime | typeof admitStamped> = {
      ...changes.declare(
        guard,
        scope && { kind: "consequence", owner: scope.owner },
      ),
      [useReading](target, active) {
        guard();
        const prior = members.snapshot();
        // [LAW:single-enforcer] The edit owns the accepted input it uses.
        // Nested preparation may publish other revisions before this one.
        function check(): undefined {
          if (!prior.unchanged(target) || (active && !active()))
            throw new Refusal(target, Error("edit input changed"));
        }
        (inputChecks ??= []).push(check);
        return check;
      },
      [useReceiver](target, receiver) {
        guard();
        const owner = receivingOwner(receiver);
        const route = inputRoute(receiver);
        function paired() {
          const step = graph.installed.steps.get(owner);
          return (
            !!members.get(owner) &&
            !retiring.has(owner) &&
            (!route ||
              route.kind !== "external" ||
              !route.output ||
              route.output === target) &&
            !!step &&
            "receiving" in step.rule &&
            !!step.rule.receiving &&
            step.outputs.some((output) => output.reading === target)
          );
        }
        if (!paired()) throw new Refusal(receiver, Error("receiver retired"));
        return draft[useReading](target, paired);
      },
      [useTime]() {
        guard();
        if (!timing) throw Error("expected a timed world");
        return { tick: timing.tick(), step: timing.step };
      },
      [admitStamped](allocate, onRetired) {
        return adding()[admitStamped](allocate, onRetired);
      },
      emitAt(tick, cause, payload) {
        return adding().emitAt(tick, cause, payload);
      },
      queue(tick, cause, target, update) {
        return adding().queue(tick, cause, target, update);
      },
      queueRelease(tick, cause, target) {
        return adding().queueRelease(tick, cause, target);
      },
      at(tick, cause, target, update) {
        return adding().at(tick, cause, target, update);
      },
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
      contributeOnChange(
        to,
        supply,
        operation,
        roles,
        provider,
        project,
        ...policy
      ) {
        return adding().contributeOnChange(
          to,
          supply,
          operation,
          roles,
          provider,
          project,
          ...policy,
        );
      },
      transfer(pair, supply, operation, roles, provider, project, ...policy) {
        return adding().transfer(
          pair,
          supply,
          operation,
          roles,
          provider,
          project,
          ...policy,
        );
      },
      transferEach(
        pair,
        supply,
        operation,
        roles,
        provider,
        project,
        ...policy
      ) {
        return adding().transferEach(
          pair,
          supply,
          operation,
          roles,
          provider,
          project,
          ...policy,
        );
      },
      transform(rule, roles, provider, project, resolve, ...policy) {
        return adding().transform(
          rule,
          roles,
          provider,
          project,
          resolve,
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
  // Close the declaration before calling any accessor on the selected
  // outputs. Each resolver has its own names, even within one interval.
  function declare(
    target: object,
    action: (guard: () => void) => Selection<W>,
  ) {
    let active = true;
    function guard() {
      if (!active) throw Error("edit already submitted");
      resources.checkActive();
    }
    // [LAW:single-enforcer] The world that owns the proposal attributes
    // declaration failures, including those from independently loaded authors.
    return resources.prepare(target, () => {
      let returned;
      try {
        returned = action(guard);
      } finally {
        active = false;
      }
      resources.checkActive();
      if (!Array.isArray(returned)) {
        completed(returned);
        added?.closeNames();
        return { outputs: undefined, cause: undefined } as const;
      }
      const outputs: Array<Lifetime<W>> = [];
      const count = resources.get(returned, "length");
      for (let i = 0; i < count; i++) {
        const name = resources.get(returned, i);
        const binding = name && added?.binding(name);
        if (!binding)
          return { cause: "foreign local", target: name ?? returned } as const;
        outputs.push(binding);
      }
      added?.closeNames();
      return { outputs, cause: undefined } as const;
    });
  }
  let effects: ReturnType<typeof material<W>> | undefined;
  let outputs: Array<Lifetime<W>> | undefined;
  let round: ReturnType<typeof graph.evaluate> | undefined;
  if (describe && typeof describe !== "function") {
    retiring.add(describe.owner);
    if (describe.kind === "release") {
      if (members.get(describe.target)) retiring.add(describe.target);
    } else if ("apply" in describe) describe.apply(changes);
  } else if (describe) {
    const issue = declare(describe, (guard) => describe(declaration(guard)));
    if (issue.cause) return issue;
    outputs = issue.outputs;
  } else {
    round = graph.evaluate(
      due,
      changes.commands,
      members.sample,
      members.snapshot(),
      changes.current,
      resources,
      interval,
    );
    for (const { owner, resolve } of round.evidence?.consequences ?? []) {
      const stale = round.check();
      if (stale) return stale;
      const materialChanges = (effects ??= material<W>(resources, (name) =>
        added?.binding(name),
      ));
      const issue = declare(owner, (guard) => {
        const scope = { owner, withdrawals: new Set<object>() };
        const edit = declaration(guard, scope);
        const draft: MaterialEdit<W> = {
          ...edit,
          ...materialChanges.commands(owner, guard, scope.withdrawals, edit),
        };
        return resolve(draft);
      });
      if (issue.cause) return issue;
      if (issue.outputs)
        effects.returned.push({ owner, bindings: issue.outputs });
    }
  }
  let topology:
    | {
        current: () => boolean;
        wakes: Array<Due<W>>;
        publish: (prior?: Resumed<W>) => void;
      }
    | undefined;
  function checkMembership() {
    checkInputs();
    const departing: ReadonlySet<object> = retiring;
    if (repeated)
      return { cause: "conflicting writes", target: repeated } as const;
    for (const target of retiring)
      if (!members.get(target))
        return { cause: "inactive reference", target } as const;
    const invalid =
      round?.check() ??
      changes.check(retiring, graph.occupied) ??
      effects?.check(changes.written) ??
      required.releaseConflict(retiring) ??
      added?.checkMembership(
        required,
        retiring,
        (ref) => !!members.value(ref) && !departing.has(ref),
        (ref) => !!members.get(ref) && !departing.has(ref),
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
  effects?.prepare();
  const inactiveReceiver = added?.prepare();
  if (inactiveReceiver) return inactiveReceiver;
  const restore =
    seed &&
    added &&
    prepareFrontier(seed, added.calculations, (ref, value) =>
      resources.prepare(ref, () => {
        const copy = added?.value(ref)?.copy;
        if (!copy) throw Error("missing capture policy");
        const saved = copy(value);
        return () => copy(saved);
      }),
    );
  const selection = changes.prepare(() => {
    checkInputs();
    if (
      describe &&
      typeof describe !== "function" &&
      !members.get(describe.owner)
    )
      return { cause: "inactive reference" as const, target: describe.owner };
    return round?.check();
  });
  if (selection.cause) return selection;
  const { prepared } = selection;
  function reading(ref: Reading<W, unknown>) {
    return prepared.get(ref) ?? added?.current(ref) ?? members.value(ref);
  }
  let invalidate: (() => void) | undefined;
  return {
    cause: undefined,
    retiring,
    trace() {
      return {
        submissions:
          added?.contributions.map(({ source, to }) => ({ source, to })) ?? [],
        assignments: Array.from(changes.records(retiring)),
        withdrawals: Array.from(retiring, (target) => ({
          target,
          owner: removedBy?.get(target),
        })),
        evaluated: round?.evidence
          ? Array.from(round.evidence.evaluated, (step) => step.owner)
          : [],
      };
    },
    prepared,
    evidence: round?.evidence && {
      emissions: round.evidence.emissions,
      transfers: effects
        ? [...round.evidence.transfers, ...effects.transfers]
        : round.evidence.transfers,
      returned: effects?.returned ?? [],
    },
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
      const work = topology?.wakes.length ? [...due, ...topology.wakes] : due;
      invalidate = graph.invalidate(
        work,
        prepared,
        members,
        retiring,
        round ? undefined : changes.covers,
        round?.evidence && round.responds,
        interval?.end.value ?? timing?.tick().value,
        resources.checkActive,
      );
      // A final instant can still accept commands and resting results.
      // Only a surviving request for another interval needs a successor.
      if (
        timing &&
        (interval?.end.value ?? timing.tick().value) === Number.MAX_SAFE_INTEGER
      ) {
        const target =
          added?.calculations[0]?.owner ??
          added?.incoming[0]?.to ??
          work.find(({ step }) => !retiring.has(step.owner))?.step.owner;
        if (target)
          return { cause: "unrepresentable interval", target } as const;
      }
      return undefined;
    },
    publish(revision: number) {
      // A retiring donor's current result was available to its collector.
      // The accepted state has no intermediate version of that donor.
      const departing: ReadonlySet<object> = retiring;
      for (const [ref, value] of prepared) {
        if (departing.has(ref)) value.discard?.();
        else members.publish(ref, value);
      }
      added?.publish(members, required);
      round?.publish();
      topology?.publish(restore);
      added?.contributions.forEach((item, index) =>
        graph.submit({
          offer: item,
          origin: { kind: "submission", revision, index },
        }),
      );
      invalidate?.();
      for (const target of retiring) members.retire(target, revision);
      return outputs as unknown as Bindings<R>;
    },
  } as const;
}
