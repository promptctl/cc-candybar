import { attempt } from "./provision.js";
import { work } from "./work.js";
import type { Lifetime, Reading, Sample, Read } from "./access.js";
import type { Writes } from "./writes.js";
import { empty, order, type Calculation, type Dependency } from "./order.js";
function differs<W extends symbol>(
  input: Dependency<W>,
  prior: Sample<W>,
  next: () => unknown,
) {
  const before = prior(input)();
  const after = next();
  const a = input.select(before);
  const b = input.select(after);
  return !input.same(a, b);
}
export function dependencies<W extends symbol>() {
  let plan = empty<W>();
  const ready = new Set<Calculation<W>>();
  // An external override may already equal the next result. Compare a
  // current reading to what its consumer saw, not the intervening edit.
  const consumed = new WeakMap<Dependency<W>, unknown>();
  return {
    get pending() {
      return ready.size !== 0;
    },
    invalidate(
      prepared: ReadonlyMap<Reading<W, unknown>, Read<unknown>>,
      prior: Sample<W>,
      retiring: ReadonlySet<Lifetime<W>>,
      calculated: boolean,
    ) {
      const due: Array<Calculation<W>> = [];
      for (const [reading, proposed] of prepared) {
        if (!calculated)
          for (const { step: writer } of plan.writers.get(reading) ?? []) {
            if (!retiring.has(writer.owner)) due.push(writer);
          }
        for (const { input, step } of plan.consumers.get(reading) ?? []) {
          if (
            input.when === "accepted" &&
            !retiring.has(step.owner) &&
            attempt(reading, () => differs(input, prior, () => proposed.read()))
          )
            due.push(step);
        }
      }
      return () => {
        for (const step of due) ready.add(step);
      };
    },
    change(
      added: ReadonlyArray<Calculation<W>>,
      retiring: ReadonlySet<Lifetime<W>>,
    ) {
      let next: typeof plan.steps | undefined;
      for (const owner of retiring)
        if (plan.steps.has(owner)) {
          next ??= new Map(plan.steps);
          next.delete(owner);
        }
      if (!next && !added.length) return undefined;
      const proposed = next ?? new Map(plan.steps);
      for (const step of added) proposed.set(step.owner, step);
      const ordered = order(proposed);
      if (ordered.cause) return ordered;
      const baseline = plan.steps;
      return {
        current: () => baseline === plan.steps,
        publish() {
          for (const owner of retiring) {
            const step = plan.steps.get(owner);
            if (step) ready.delete(step);
          }
          for (const step of added) ready.add(step);
          plan = ordered.plan;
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
    ) {
      const baseline = plan.steps;
      let checked = snapshot.publication;
      const touched = new Set<Reading<W, unknown>>();
      function stale(target: object) {
        return { cause: "stale calculation", target } as const;
      }
      function check() {
        if (baseline !== plan.steps) {
          for (const owner of baseline.keys())
            if (!plan.steps.has(owner)) return stale(owner);
          for (const owner of plan.steps.keys())
            if (!baseline.has(owner)) return stale(owner);
        }
        if (checked !== snapshot.publication) {
          for (const target of touched)
            if (!snapshot.unchanged(target)) return stale(target);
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
      const pending = work(ready, plan.rank);
      const observed = new Map<Dependency<W>, unknown>();
      const sample = (input: Dependency<W>) => {
        const capture = resources.prepare(input.reading, () =>
          input.when === "accepted"
            ? prior(input)
            : (current(input.reading) ?? prior(input)),
        );
        return () => {
          const value = resources.prepare(input.reading, capture);
          checkActive();
          const selected = input.select(value);
          if (input.when === "current") observed.set(input, selected);
          return selected;
        };
      };
      function failed(invalid: ReturnType<typeof stale>) {
        return { check: () => invalid, publish: () => {} };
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
            const values = step.evaluate(sample, checkActive);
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
                if (input.when !== "current" || pending.scheduled.has(consumer))
                  continue;
                checkActive();
                const capture = current(reading);
                checkActive();
                if (!capture) throw Error("missing producer");
                const next = resources.prepare(reading, capture);
                checkActive();
                const selected = input.select(next);
                checkActive();
                if (!input.same(consumed.get(input), selected))
                  pending.add(consumer);
              }
          });
        } catch (error) {
          const conflict = check();
          if (conflict) return failed(conflict);
          throw error;
        }
      }
      return {
        check,
        publish() {
          for (const step of pending.scheduled) ready.delete(step);
          for (const [input, value] of observed) consumed.set(input, value);
        },
      };
    },
    dispose() {
      plan = empty<W>();
      ready.clear();
    },
  };
}
