import type { Timing } from "./schedule.js";
import { differs } from "./input.js";
import type { Consequence } from "./declaration.js";
import { distribute, solved } from "./contribution.js";
import { resolveNeeds, listens, type Need } from "./needs.js";
import type { PreparedEvolution } from "./evolution.js";
import type { Applied, Contribution, Delivery } from "./contribution.js";
import type { Interval } from "./description.js";
import type { Emission } from "./occurrence.js";
import { overlaps, type Span } from "./coverage.js";
import { attempt, NumericalFault } from "./provision.js";
import { work } from "./work.js";
import type { Lifetime, Reading, Sample, Read } from "./access.js";
import type { Writes } from "./writes.js";
import {
  empty,
  order,
  recipient,
  type Calculation,
  type Dependency,
} from "./order.js";

type Needs<W extends symbol> = ReadonlyArray<Need<Dependency<W>>>;
function listening<W extends symbol>(
  step: Calculation<W>,
  input: Dependency<W>,
  needs = "needs" in step.rule ? step.rule.needs : undefined,
) {
  return !needs || listens(needs, input);
}
export function dependencies<W extends symbol>(future?: Timing<W>["pending"]) {
  let plan = empty<W>();
  const noInput: readonly unknown[] = [];
  let latest: { to: Lifetime<W> } | undefined;
  const ready = new Set<Calculation<W>>();
  const timed = new Set<Calculation<W>>();
  function schedule(step: Calculation<W>) {
    (plan.timed.has(step) ? timed : ready).add(step);
  }
  // Only an external override separates the most recent calculated result
  // from accepted storage. Preserve that earlier reading until recalculation.
  type Earlier = WeakMap<Dependency<W>, () => unknown>;
  const overridden = new Map<Reading<W, unknown>, Earlier>();
  return {
    wake(owner: Lifetime<W>) {
      const step = plan.steps.get(owner);
      if (!step) throw Error("lost waiting participant");
      step.cancelDeadline?.();
      step.cancelDeadline = undefined;
      schedule(step);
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
    submit(contribution: Contribution<W>) {
      const resolved = recipient(plan.steps, contribution.to);
      if (!resolved) throw Error("lost receiver");
      resolved.inbox.submit(contribution);
      latest = { to: contribution.to };
      schedule(resolved.step);
    },
    emits(owner: object) {
      const steps: ReadonlyMap<object, Calculation<W>> = plan.steps;
      const step = steps.get(owner);
      return !!step && plan.declared.has(step);
    },
    pending(mode: "direct" | "interval") {
      return ready.size !== 0 || (mode === "interval" && timed.size !== 0);
    },
    invalidate(
      prepared: ReadonlyMap<Reading<W, unknown>, Read<unknown>>,
      prior: Sample<W>,
      retiring: ReadonlySet<Lifetime<W>>,
      overrides:
        | ((target: Reading<W, unknown>, coverage: Span | undefined) => boolean)
        | undefined,
      responds = listening<W>,
    ) {
      const due: Array<Calculation<W>> = [];
      const previous: Array<readonly [Reading<W, unknown>, Earlier]> = [];
      for (const [reading, proposed] of prepared) {
        let changedOutput = false;
        if (overrides || retiring.size)
          for (const { step: writer, output } of plan.writers.get(reading) ??
            []) {
            // Replacing a writer can also replace its value before the
            // successor's first step. Its readers last saw the old value.
            if (retiring.has(writer.owner)) {
              changedOutput = true;
              continue;
            }
            if (
              overrides?.(reading, output.coverage) &&
              differs(
                output,
                () => prior(output)(),
                () => proposed.read(),
              )
            ) {
              changedOutput = true;
              due.push(writer);
            }
          }
        const existing = overridden.get(reading);
        if (existing && changedOutput && !overrides)
          previous.push([reading, existing]);
        const preserve = changedOutput && !existing;
        let earlier: Earlier | undefined;
        for (const { input, step } of plan.consumers.get(reading) ?? []) {
          if (retiring.has(step.owner) || !responds(step, input)) continue;
          if (input.when === "accepted") {
            if (
              differs(
                input,
                () => prior(input)(),
                () => proposed.read(),
              )
            )
              due.push(step);
          } else if (preserve) {
            earlier ??= new WeakMap();
            earlier.set(
              input,
              attempt(reading, () => prior(input)),
            );
          }
        }
        if (earlier) previous.push([reading, earlier]);
      }
      return () => {
        if (!overrides && overridden.size)
          for (const reading of prepared.keys()) overridden.delete(reading);
        for (const [reading, capture] of previous)
          overridden.set(reading, capture);
        for (const step of due) schedule(step);
      };
    },
    change(
      added: ReadonlyArray<Calculation<W>>,
      retiring: ReadonlySet<Lifetime<W>>,
      incoming?: ReadonlyArray<Pick<Contribution<W>, "to">>,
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
      if (incoming)
        for (const { to } of incoming)
          if (!recipient(next ?? plan.steps, to))
            return {
              cause: "inactive endpoint",
              target: to,
              role: "receiver",
            } as const;
      if (!next) return undefined;
      const ordered = order(next);
      if (ordered.cause) return ordered;
      const baseline = plan.steps;
      return {
        cause: undefined,
        current: () => baseline === plan.steps,
        publish() {
          const outstanding = [...ready, ...timed];
          ready.clear();
          timed.clear();
          for (const owner of retiring) baseline.get(owner)?.cancelDeadline?.();
          plan = ordered.plan;
          for (const step of outstanding)
            if (!retiring.has(step.owner)) schedule(step);
          for (const step of added) schedule(step);
          for (const reading of overridden.keys())
            if (!plan.writers.has(reading)) overridden.delete(reading);
        },
      };
    },
    evaluate(
      writes: Writes<W>,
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
              for (const step of queue)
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
      const commit: Array<() => void> = [];
      const emissions: Emission[] = [];
      const transfers: Applied[] = [];
      const consequences: Array<{
        owner: Lifetime<W>;
        resolve: Consequence<W>;
      }> = [];
      let proposedNeeds: Map<Calculation<W>, Needs<W>> | undefined;
      let calculated: Map<Calculation<W>, unknown[]> | undefined;
      function enqueue(step: Calculation<W>) {
        if (!interval && plan.timed.has(step))
          commit.push(() => schedule(step));
        else pending.add(step);
      }
      function deliver(owner: Lifetime<W>, value: unknown) {
        const receiver = plan.steps.get(owner);
        if (!receiver) throw Error("lost receiver");
        calculated ??= new Map();
        const batch = calculated.get(receiver) ?? [];
        batch.push(value);
        calculated.set(receiver, batch);
        pending.add(receiver);
      }
      function send({
        offer,
        needs,
      }: Delivery<W>): PreparedEvolution & { resolve?: Consequence<W> } {
        checkActive();
        if (offer) transfers.push(distribute(offer, deliver, checkActive));
        return { output: [], needs };
      }
      function evaluate(step: Calculation<W>) {
        const { rule } = step;
        if ("evaluate" in rule) return rule.evaluate(sample, checkActive);
        if (!interval) throw Error("missing simulation interval");
        const result =
          "send" in rule
            ? send(rule.send(sample, checkActive, interval))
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
            step.outputs,
            result.exchanges,
            checkActive,
            transfers,
          );
        if (result.occurrences?.length) {
          const position = plan.declared.get(step);
          if (position === undefined) throw Error("unplanned producer");
          for (const fact of result.occurrences)
            emissions.push({ origin: step.owner, position, ...fact });
        }
        const needs = resolveNeeds(step.inputs, result.needs);
        if (
          needs.some((need) => need.kind === "change") ||
          rule.needs.some((need) => need.kind === "change")
        ) {
          proposedNeeds ??= new Map();
          proposedNeeds.set(step, needs);
        }
        commit.push(() => {
          if ("receiving" in rule) rule.receiving?.consume();
          result.publish?.();
          rule.needs = needs;
          step.cancelDeadline?.();
          let first: Extract<Need, { kind: "at" }> | undefined;
          for (const need of needs)
            if (
              need.kind === "at" &&
              (!first || need.tick.value < first.tick.value)
            )
              first = need;
          step.cancelDeadline =
            first &&
            future?.add({
              owner: step.owner,
              tick: first.tick.value,
              cause: first.cause,
              kind: "wake",
            });
          if (needs.some((need) => need.kind === "advance")) schedule(step);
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
      function failed(invalid: ReturnType<typeof stale>) {
        return {
          evidence: undefined,
          check: () => invalid,
          publish: () => {},
        };
      }
      for (let step = pending.next(); step; step = pending.next()) {
        const invalid = check();
        if (invalid) return failed(invalid);
        for (const uses of [step.inputs, step.outputs])
          for (const { reading } of uses) {
            if (!snapshot.unchanged(reading)) return failed(stale(reading));
            touched.add(reading);
          }
        try {
          const active = step;
          resources.prepare(step.owner, () => {
            const step = active;
            const values = evaluate(step);
            checkActive();
            if (values.length !== step.outputs.length)
              throw Error("wrong result count");
            for (const [index, output] of step.outputs.entries()) {
              checkActive();
              const value = values[index];
              checkActive();
              output.assign(writes, value);
            }
            for (const { reading } of step.outputs)
              for (const { input, step: consumer } of plan.consumers.get(
                reading,
              ) ?? []) {
                if (
                  input.when !== "current" ||
                  pending.scheduled.has(consumer) ||
                  !listening(consumer, input)
                )
                  continue;
                checkActive();
                const capture = current(reading);
                checkActive();
                if (!capture) throw Error("missing producer");
                // A comparison may retain its sample. An external location
                // can issue a fresh view only while that value is live. Each
                // reader gets its own view of structured data. Without a
                // fresh view a retry must recompute that reader.
                const earlier = overridden.get(reading);
                const previous = earlier
                  ? earlier.get(input)
                  : () => prior(input)();
                if (!previous) {
                  enqueue(consumer);
                  continue;
                }
                const before = () => {
                  const value = previous();
                  if (
                    typeof value === "function" ||
                    (value !== null && typeof value === "object")
                  )
                    earlier?.delete(input);
                  return value;
                };
                if (differs(input, before, capture, checkActive))
                  enqueue(consumer);
              }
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
