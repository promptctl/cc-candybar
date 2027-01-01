import type { Resumed, Earlier as Prior } from "./frontier.js";
import type { Appointment, Timing } from "./schedule.js";
import { isScalar } from "./values.js";
import { differs } from "./input.js";
import type { Consequence } from "./declaration.js";
import {
  distribute,
  joint,
  jointPayment,
  solved,
  type JointWork,
} from "./contribution.js";
import {
  prepareNeeds,
  cancelDeadline,
  resolveNeeds,
  listens,
  captureNeeds,
  type Need,
} from "./needs.js";
import type { PreparedEvolution } from "./evolution.js";
import type {
  Applied,
  Incoming,
  Delivery,
  Flow,
  Submission,
} from "./contribution.js";
import type { Interval } from "./description.js";
import type { Emission } from "./occurrence.js";
import { overlaps, type Span } from "./coverage.js";
import { attempt, NumericalFault } from "./provision.js";
import {
  work,
  type DemandTrigger,
  type Queued,
  type Trigger,
  type Due,
} from "./work.js";
import type {
  Lifetime,
  Reading,
  Sample,
  Prepared,
  registry,
} from "./access.js";
import type { Writes } from "./writes.js";
import {
  empty,
  order,
  recipient,
  type Calculation,
  type InstalledPlan,
  type Dependency,
} from "./order.js";

type Needs<W extends symbol> = ReadonlyArray<Need<Dependency<W>>>;
// Visit each connected joint calculation once, including its endpoints.
function visitJoint<W extends symbol>(
  start: Calculation<W>,
  joints: ReadonlyMap<Calculation<W>, ReadonlySet<Calculation<W>>>,
  seen: Set<Calculation<W>>,
  visit: (step: Calculation<W>) => void,
) {
  if (!joints.has(start) || seen.has(start)) return;
  const todo = [start];
  while (todo.length) {
    const step = todo.pop()!;
    if (seen.has(step)) continue;
    seen.add(step);
    visit(step);
    for (const next of joints.get(step) ?? [])
      if (!seen.has(next)) todo.push(next);
  }
}
function changed<W extends symbol>(
  step: Calculation<W>,
  input: Dependency<W>,
): Due<W> {
  return {
    step,
    reason: { kind: "input", role: input.role, endpoint: input.reading },
  };
}
function listening<W extends symbol>(
  step: Calculation<W>,
  input: Dependency<W>,
  needs = "needs" in step.rule ? step.rule.needs : undefined,
) {
  return !needs || listens(needs, input);
}
export function dependencies<W extends symbol>(future?: Timing<W>["pending"]) {
  let plan = empty<W>();
  const jointNames = new WeakMap<Calculation<W>, symbol>();
  const noInput: readonly unknown[] = [];
  let latest: { to: Lifetime<W> } | undefined;
  const ready = new Map<Calculation<W>, Queued<W>>();
  const timed = new Map<Calculation<W>, Queued<W>>();
  function demand(reason: Trigger<W>): reason is DemandTrigger<W> {
    return reason.kind === "advance" || reason.kind === "deadline";
  }
  function schedule(step: Calculation<W>, reason: Queued<W>) {
    const queue = plan.timed.has(step) ? timed : ready;
    // The first trigger made this execution necessary. Later changes
    // coalesce into it without replacing that cause.
    const pending = queue.get(step);
    if (!pending || pending.kind === "compare") {
      queue.set(
        step,
        pending?.kind === "compare" && demand(reason)
          ? { ...reason, signal: reason.signal ?? pending }
          : reason,
      );
    } else if (demand(pending)) {
      const signal = pending.signal;
      const incoming = demand(reason) ? reason.signal : reason;
      if (incoming && (!signal || signal.kind === "compare"))
        queue.set(step, { ...pending, signal: incoming });
    }
  }
  function replaceDemand(step: Calculation<W>) {
    const queue = plan.timed.has(step) ? timed : ready;
    const pending = queue.get(step);
    if (pending && demand(pending)) {
      const signal = pending.signal;
      if (signal) queue.set(step, signal);
      else queue.delete(step);
    }
  }
  // Only an external override separates the most recent calculated result
  // from accepted storage. Preserve that earlier reading until recalculation.
  type Earlier = Prior<W>;
  const overridden = new Map<Reading<W, unknown>, Earlier>();
  function queued(step: Calculation<W>) {
    return ready.get(step) ?? timed.get(step);
  }
  function trigger(step: Calculation<W>): Trigger<W> | undefined {
    const pending = queued(step);
    if (!pending || !demand(pending) || !pending.signal) return pending;
    const { signal: _signal, ...first } = pending;
    return first;
  }
  return {
    execution: () => ({ steps: plan.steps, trigger: queued, overridden }),
    trigger,
    get installed(): InstalledPlan<W> {
      return plan;
    },
    wake({ owner, tick, cause }: Appointment<W>) {
      const step = plan.steps.get(owner);
      if (!step || !("evolve" in step.rule))
        throw Error("lost waiting participant");
      cancelDeadline(step.rule);
      schedule(step, {
        kind: "deadline",
        tick: Object.freeze({ unit: "simulation tick", value: tick }),
        cause,
      });
    },
    occupied(
      target: object,
      range: Span | undefined,
      retiring: ReadonlySet<object>,
    ) {
      return (
        plan.writers
          .get(target)
          ?.some(
            ({ step, output }) =>
              !retiring.has(step.owner) && overlaps(output.coverage, range),
          ) ?? false
      );
    },
    submit(payment: Submission<W>) {
      const contribution = payment.offer;
      const resolved = recipient(plan.steps, contribution.to);
      if (!resolved) throw Error("lost receiver");
      resolved.inbox.submit(payment);
      latest = { to: contribution.to };
      schedule(resolved.step, {
        kind: "contribution",
        source: contribution.source,
      });
    },
    pending(mode: "direct" | "interval") {
      return ready.size !== 0 || (mode === "interval" && timed.size !== 0);
    },
    invalidate(
      due: Array<Due<W>>,
      prepared: ReadonlyMap<Reading<W, unknown>, Prepared<unknown>>,
      {
        sample: prior,
        baseline,
      }: Pick<ReturnType<typeof registry<W>>, "sample" | "baseline">,
      retiring: ReadonlySet<Lifetime<W>>,
      overrides:
        | ((target: Reading<W, unknown>, coverage: Span | undefined) => boolean)
        | undefined,
      responds = listening<W>,
      now?: number,
      check: () => void = () => {},
    ) {
      const previous: Array<readonly [Reading<W, unknown>, Earlier]> = [];
      const workChanges = new Map<
        Calculation<W>,
        ReturnType<typeof prepareNeeds<W, Dependency<W>>>
      >();
      const editedDue: Array<Due<W>> = [];
      for (const [reading, proposed] of prepared) {
        let changedOutput = false;
        let solving = false;
        if (overrides || retiring.size)
          for (const { step: writer, output } of plan.writers.get(reading) ??
            []) {
            // Replacing a writer can also replace its value before the
            // successor's first step. Its readers last saw the old value.
            if (retiring.has(writer.owner)) {
              changedOutput = true;
              continue;
            }
            if (!overrides?.(reading, output.coverage)) continue;
            if ("receiving" in writer.rule)
              writer.rule.receiving?.checkPending(output, proposed);
            // [LAW:one-source-of-truth] A direct edit publishes the owner's
            // replacement needs with the reading, without running its solver.
            if (
              "editedNeeds" in writer.rule &&
              writer.rule.editedNeeds &&
              "needs" in writer.rule
            ) {
              const existingChange = workChanges.get(writer);
              if (existingChange) {
                solving =
                  !!existingChange.immediate && !retiring.has(writer.owner);
              } else {
                const values = writer.outputs.map((destination) => {
                  const edit = prepared.get(destination.reading);
                  return edit ? edit.read() : prior(destination)();
                });
                if ("receiving" in writer.rule)
                  writer.rule.receiving?.checkProposed(
                    values,
                    (candidate) =>
                      prepared.has(candidate.reading) &&
                      !!overrides?.(candidate.reading, candidate.coverage),
                  );
                const editedNeeds = writer.rule.editedNeeds;
                const requested = attempt(writer.owner, () =>
                  editedNeeds(values),
                );
                if (
                  now === undefined &&
                  requested.some((n) => n.kind === "at" || n.kind === "ending")
                )
                  throw Error("expected a timed world");
                const needs = resolveNeeds(
                  writer.inputs,
                  captureNeeds(requested, now ?? 0, check),
                );
                const change = prepareNeeds(
                  writer.rule,
                  needs,
                  writer.owner,
                  future,
                );
                workChanges.set(writer, change);
                if (change.immediate && !retiring.has(writer.owner)) {
                  solving = true;
                  editedDue.push({ step: writer, reason: change.immediate });
                }
              }
            }
            if (
              differs(
                output,
                () => prior(output)(),
                () => proposed.read(),
              )
            ) {
              changedOutput = true;
              due.push({
                step: writer,
                reason: workChanges.has(writer)
                  ? { kind: "compare" }
                  : { kind: "override", target: reading },
              });
            }
          }
        const existing = overridden.get(reading);
        if (existing && changedOutput && !overrides)
          previous.push([reading, existing]);
        // Only an accepted reader can act on this edit straight away.
        // An unchanged writer may still be activated by a different input
        // or an incoming transfer during the round.
        const uses = plan.consumers.get(reading) ?? [];
        let compare = false;
        for (const { input, step } of uses) {
          if (retiring.has(step.owner) || !responds(step, input)) continue;
          // The solve will publish the current value. Retain a comparison
          // signal in case its independently replaceable demand is cancelled.
          if (input.when === "current" && solving) {
            compare = true;
            continue;
          }
          if (
            input.when === "current" &&
            (!overrides || changedOutput || existing || compare)
          )
            continue;
          if (
            !differs(
              input,
              () => prior(input)(),
              () => proposed.read(),
            )
          )
            continue;
          if (input.when === "accepted") due.push(changed(step, input));
          else compare = true;
        }
        if (compare) {
          const writer = plan.writers.get(reading)![0]!.step;
          due.push({ step: writer, reason: { kind: "compare" } });
        }
        if (!existing && (changedOutput || compare)) {
          let earlier: Earlier | undefined;
          for (const { input, step } of uses) {
            if (
              input.when !== "current" ||
              retiring.has(step.owner) ||
              !responds(step, input)
            )
              continue;
            earlier ??= new WeakMap();
            const retained = attempt(reading, () => baseline(reading));
            if (retained) earlier.set(input, retained);
            else {
              // Select while the old storage is live. Even a one-use view
              // can supply a scalar that survives any number of refusals.
              const value = attempt(reading, () => prior(input)());
              earlier.set(input, {
                selected: attempt(input.owner, () => input.select(value)),
              });
            }
          }
          if (earlier) previous.push([reading, earlier]);
        }
      }
      // Direct edits replace demand before notifying readers. Include their
      // immediate work in validation in the same order as publication.
      if (editedDue.length) {
        const notifications = due.splice(0);
        for (const item of editedDue) due.push(item);
        for (const item of notifications) due.push(item);
      }
      return () => {
        for (const [step, change] of workChanges) {
          // A contribution or input still owns a real wake. Only the prior
          // calculation's obsolete appointment may be replaced here.
          replaceDemand(step);
          change.publish();
        }
        if (!overrides && overridden.size)
          for (const reading of prepared.keys()) overridden.delete(reading);
        for (const [reading, capture] of previous)
          overridden.set(reading, capture);
        for (const { step, reason } of due)
          if (!retiring.has(step.owner)) schedule(step, reason);
      };
    },
    change(
      added: ReadonlyArray<Calculation<W>>,
      retiring: ReadonlySet<Lifetime<W>>,
      incoming?: ReadonlyArray<Incoming<W>>,
    ) {
      let next: typeof plan.steps | undefined;
      for (const owner of retiring)
        if (plan.steps.has(owner)) {
          next ??= new Map(plan.steps);
          next.delete(owner);
        }
      for (const step of added) {
        next ??= new Map(plan.steps);
        next.set(step.owner, step);
      }
      const baseline = plan.steps;
      if (incoming)
        for (const request of incoming) {
          const resolved = recipient(next ?? plan.steps, request.to);
          if (!resolved)
            return {
              cause: "inactive endpoint",
              target: request.to,
              role: "receiver",
            } as const;
          if (!resolved.inbox.allows(request.to, "submission"))
            return {
              cause: "incompatible endpoint",
              target: request.to,
              role: "receiver",
            } as const;
          request.prepare = (check) => {
            const accepted = resolved.inbox.accept(request.capture, () => {
              check();
              // A nested topology edit can retire the selected receiver.
              // A receiver declared in this edit is still provisional.
              return (
                baseline === plan.steps ||
                plan.steps.get(resolved.step.owner) === resolved.step ||
                added.includes(resolved.step)
              );
            });
            request.validate = accepted?.validate;
            return accepted?.item;
          };
        }
      if (!next) return undefined;
      const ordered = order(next);
      if (ordered.cause) return ordered;
      // Removing a joint removes its continuing terms. Stage the surviving
      // neighbors' work with the rest of the proposal, before clock checks.
      const affected = new Set<Calculation<W>>();
      for (const owner of retiring) {
        const step = baseline.get(owner);
        if (step) visitJoint(step, plan.joints, affected, () => {});
      }
      const wakes: Array<Due<W>> = [];
      for (const step of affected)
        if (ordered.plan.steps.get(step.owner) === step)
          wakes.push({
            step,
            reason: { kind: "topology", cause: "joint transfer removed" },
          });
      return {
        cause: undefined,
        wakes,
        current: () => baseline === plan.steps,
        publish(prior?: Resumed<W>) {
          const outstanding = [...ready, ...timed];
          ready.clear();
          timed.clear();
          for (const owner of retiring) {
            const rule = baseline.get(owner)?.rule;
            if (rule && "evolve" in rule) cancelDeadline(rule);
          }
          plan = ordered.plan;
          for (const [step, reason] of outstanding)
            if (!retiring.has(step.owner)) schedule(step, reason);
          if (prior) {
            for (const [step, reason] of prior.pending) schedule(step, reason);
            for (const [ref, values] of prior.overridden)
              overridden.set(ref, values);
          } else
            for (const step of added) {
              const { rule } = step;
              if (
                "initialNeeds" in rule &&
                rule.initialNeeds !== undefined &&
                "needs" in rule
              ) {
                const initial = prepareNeeds(
                  rule,
                  rule.needs,
                  step.owner,
                  future,
                );
                initial.publish();
                if (initial.immediate) schedule(step, initial.immediate);
              } else schedule(step, { kind: "installed" });
            }
          for (const reading of overridden.keys())
            if (!plan.writers.has(reading)) overridden.delete(reading);
        },
      };
    },
    evaluate(
      due: Array<Due<W>>,
      writes: (owner: Lifetime<W>) => Writes<W>,
      prior: Sample<W>,
      snapshot: {
        readonly publication: number;
        unchanged: (ref: Reading<W, unknown>) => boolean;
      },
      current: (target: Reading<W, unknown>) => (() => unknown) | undefined,
      resources: {
        prepare: <T>(target: object, action: () => T) => T;
        checkActive: () => void;
      },
      interval?: Interval,
    ) {
      const baseline = plan.steps;
      const initialSubmission = latest;
      const initialReady = ready.size,
        initialTimed = timed.size;
      let checked = snapshot.publication;
      const touched = new Set<Reading<W, unknown>>();
      function stale(target: object) {
        return { cause: "stale calculation", target } as const;
      }
      function check() {
        if (interval && latest && initialSubmission !== latest)
          return stale(latest.to);
        if (baseline !== plan.steps) {
          for (const owner of baseline.keys())
            if (!plan.steps.has(owner)) return stale(owner);
          for (const owner of plan.steps.keys())
            if (!baseline.has(owner)) return stale(owner);
        }
        if (checked !== snapshot.publication) {
          for (const target of touched)
            if (!snapshot.unchanged(target)) return stale(target);
          // Independent edits may have woken a previously sleeping owner.
          // Its first interval still starts at this tick. Only accepted
          // rounds can consume work, so a new request grows its queue.
          if (
            interval &&
            (ready.size !== initialReady || timed.size !== initialTimed)
          ) {
            for (const queue of [ready, timed])
              for (const step of queue.keys())
                if (!pending.scheduled.has(step)) return stale(step.owner);
          }
          checked = snapshot.publication;
        }
        return undefined;
      }
      // A prepared read, capture or projection can submit a separate edit.
      // Never pass a mixture of revisions to the next application callback.
      function checkActive() {
        resources.checkActive();
        const invalid = check();
        if (invalid) throw invalid;
      }
      const pending = work(ready, plan.rank, interval ? timed : undefined);
      const joints = plan.joints.size ? new Set<Calculation<W>>() : undefined;
      function include(step: Calculation<W>) {
        pending.add(step);
        if (interval && joints)
          visitJoint(step, plan.joints, joints, (related) => {
            if (related !== step) pending.add(related);
          });
      }
      if (interval && joints)
        for (const step of Array.from(pending.scheduled))
          visitJoint(step, plan.joints, joints, (related) => {
            if (related !== step) pending.add(related);
          });
      const commit: Array<() => void> = [];
      const emissions: Emission[] = [];
      const transfers: Applied[] = [];
      const consequences: Array<{
        owner: Lifetime<W>;
        resolve: Consequence<W>;
      }> = [];
      let proposedNeeds: Map<Calculation<W>, Needs<W>> | undefined;
      let calculated: Map<Calculation<W>, unknown[]> | undefined;
      function enqueue(step: Calculation<W>, input: Dependency<W>) {
        if (!interval && plan.timed.has(step)) due.push(changed(step, input));
        else include(step);
      }
      function deliver(
        owner: Lifetime<W>,
        value: unknown,
        direction?: Flow<unknown>["direction"],
        coupled = false,
        details?: unknown,
      ) {
        const target = recipient(plan.steps, owner);
        if (!target) throw Error("lost receiver");
        const { step: receiver, inbox } = target;
        calculated ??= new Map();
        const batch = calculated.get(receiver) ?? [];
        const input = inbox.input(owner, value, direction, details);
        batch.push(
          coupled && direction ? jointPayment(input as Flow<unknown>) : input,
        );
        calculated.set(receiver, batch);
        include(receiver);
      }
      function send(
        owner: Lifetime<W>,
        { offers, needs, finish }: Delivery<W>,
        coupled: boolean,
      ): PreparedEvolution & { resolve?: Consequence<W> } {
        checkActive();
        for (const offer of offers) {
          const receipt = distribute(
            offer,
            { kind: "computed", owner },
            coupled
              ? (owner, value, direction, details) =>
                  deliver(owner, value, direction, true, details)
              : (owner, value, direction, details) =>
                  deliver(owner, value, direction, false, details),
            checkActive,
          );
          if (receipt) transfers.push(receipt);
        }
        // [LAW:one-source-of-truth] The accepted consequence releases the
        // sender only if the entire interval publishes.
        const resolve: Consequence<W> | undefined = finish
          ? (draft) => {
              draft.withdraw(owner);
              return undefined;
            }
          : undefined;
        return { output: [], needs, resolve };
      }
      function evaluate(step: Calculation<W>) {
        const { rule } = step;
        if ("evaluate" in rule) return rule.evaluate(sample, checkActive);
        if (!interval) throw Error("missing simulation interval");
        if ("send" in rule && rule.prepare) prepareJoint(step);
        const result =
          "send" in rule
            ? send(
                step.owner,
                rule.send(sample, checkActive, interval),
                !!rule[joint],
              )
            : rule.evolve(
                sample,
                checkActive,
                interval,
                rule.receiving?.prepare(
                  transfers,
                  checkActive,
                  calculated?.get(step),
                ) ?? noInput,
              );
        if (result.resolve)
          consequences.push({ owner: step.owner, resolve: result.resolve });
        if (result.exchanges)
          solved(
            step.owner,
            result.exchanges,
            (position) =>
              Number.isSafeInteger(position)
                ? step.outputs[position]
                : undefined,
            checkActive,
            transfers,
          );
        for (const load of result.loads ?? []) {
          const target = step.outputs[load.output];
          if (!target) throw Error("load outside solver coverage");
          transfers.push({
            kind: "load",
            solver: step.owner,
            to: target.reading,
            member: load.member,
            source: load.source,
            amount: load.amount,
          });
        }
        if (result.occurrences?.length) {
          const position = plan.declared.get(step);
          if (position === undefined) throw Error("unplanned producer");
          for (const fact of result.occurrences)
            emissions.push({ origin: step.owner, position, event: fact });
        }
        const needs = resolveNeeds(step.inputs, result.needs);
        if (
          needs.some((need) => need.kind === "change") ||
          rule.needs.some((need) => need.kind === "change")
        ) {
          proposedNeeds ??= new Map();
          proposedNeeds.set(step, needs);
        }
        const next = prepareNeeds(rule, needs, step.owner, future);
        if (next.immediate) due.push({ step, reason: next.immediate });
        commit.push(() => {
          if ("receiving" in rule) rule.receiving?.consume();
          result.publish?.();
          next.publish();
        });
        return result.output;
      }

      const sample = (input: Dependency<W>) => {
        const capture = resources.prepare(input.reading, () =>
          input.when === "accepted"
            ? prior(input)
            : (current(input.reading) ?? prior(input)),
        );
        return () => {
          const value = resources.prepare(input.reading, capture);
          checkActive();
          return input.select(value);
        };
      };
      const jointWork = new Map<Calculation<W>, JointWork>();
      function prepareJoint(start: Calculation<W>) {
        if (jointWork.has(start)) return;
        const members = new Set<Calculation<W>>();
        visitJoint(start, plan.joints, members, () => {});
        const names = new Set<symbol>();
        for (const member of members) {
          let name = jointNames.get(member);
          if (!name) jointNames.set(member, (name = Symbol()));
          names.add(name);
        }
        // An arbitrary joint may affect any endpoint. Its supplied routes
        // cannot safely restrict their work to a spring component.
        const full = [...members].some(
          ({ rule }) => "send" in rule && !!rule[joint] && !rule.prepare,
        );
        const work: JointWork = { members: names, full, groups: new Map() };
        try {
          for (const member of members) {
            jointWork.set(member, work);
            if ("send" in member.rule)
              member.rule.prepare?.(sample, checkActive, interval!, work);
          }
          for (const group of work.groups.values()) group.finish();
        } finally {
          // A later participant can refuse preparation. Release the earlier
          // routes even when the interval never reaches publication.
          for (const group of work.groups.values()) group.release();
        }
      }
      function failed(invalid: ReturnType<typeof stale>) {
        return {
          evidence: undefined,
          check: () => invalid,
          publish: () => {},
        };
      }
      function compareOutputs(step: Calculation<W>, calculated: boolean) {
        for (const { reading } of step.outputs) {
          if (!calculated && !overridden.has(reading)) continue;
          for (const { input, step: consumer } of plan.consumers.get(reading) ??
            []) {
            if (
              input.when !== "current" ||
              pending.runs(consumer) ||
              !listening(consumer, input)
            )
              continue;
            checkActive();
            const capture = calculated ? current(reading) : prior(input);
            checkActive();
            if (!capture) throw Error("missing producer");
            // A provider may only be able to issue one view of a departed
            // value. A repeatable baseline survives even a late refusal.
            const earlier = overridden.get(reading);
            const saved = earlier?.get(input);
            if (earlier && !saved) {
              enqueue(consumer, input);
              continue;
            }
            if (
              saved &&
              typeof saved !== "function" &&
              !isScalar(saved.selected)
            )
              earlier?.delete(input);
            const before = saved ?? (() => prior(input)());
            if (differs(input, before, capture, checkActive))
              enqueue(consumer, input);
          }

          if (!calculated)
            commit.push(() => {
              overridden.delete(reading);
            });
        }
      }
      for (let step = pending.next(); step; step = pending.next()) {
        const invalid = check();
        if (invalid) return failed(invalid);
        const run = pending.runs(step);
        for (const uses of run ? [step.inputs, step.outputs] : [step.outputs])
          for (const { reading } of uses) {
            if (!snapshot.unchanged(reading)) return failed(stale(reading));
            touched.add(reading);
          }
        try {
          const active = step;
          resources.prepare(step.owner, () => {
            const step = active;
            if (!run) return compareOutputs(step, false);
            const values = evaluate(step);
            checkActive();
            if (values.length !== step.outputs.length)
              throw Error("wrong result count");
            const destinations = step.outputs.length
              ? writes(step.owner)
              : undefined;
            if (destinations)
              for (const [index, output] of step.outputs.entries()) {
                checkActive();
                const value = values[index];
                checkActive();
                output.assign(destinations, value);
                const { members } = output;
                if (interval && members && "evolve" in step.rule) {
                  checkActive();
                  const capture = current(output.reading);
                  checkActive();
                  if (!capture) throw Error("missing prepared group");
                  const prepared = resources.prepare(output.reading, capture);
                  checkActive();
                  solved(
                    step.owner,
                    members.exchanges(prepared),
                    (id) =>
                      typeof id === "symbol" && members.has(prepared, id)
                        ? output
                        : undefined,
                    checkActive,
                    transfers,
                  );
                }
              }
            compareOutputs(step, true);
          });
        } catch (error) {
          if (error instanceof NumericalFault) throw error;
          const conflict = check();
          if (conflict) return failed(conflict);
          throw error;
        }
      }
      return {
        responds(step: Calculation<W>, input: Dependency<W>) {
          return listening(step, input, proposedNeeds?.get(step));
        },
        evidence: {
          evaluated: pending.evaluated,
          consequences,
          emissions,
          transfers,
        },
        check,
        publish() {
          for (const step of pending.scheduled) {
            ready.delete(step);
            timed.delete(step);
          }
          for (const apply of commit) apply();
        },
      };
    },
    dispose() {
      future?.clear();
      plan = empty<W>();
      ready.clear();
      timed.clear();
      overridden.clear();
      latest = undefined;
    },
  };
}
