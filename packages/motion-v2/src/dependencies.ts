import { attempt } from "./provision.js";
import { work } from "./work.js";
import type { Lifetime, Reading, Sample, Read } from "./access.js";
import type { Use } from "./requirements.js";
import type { InputAt } from "./input.js";
import type { Span } from "./coverage.js";
import { overlaps } from "./coverage.js";
import type { Writes } from "./writes.js";

export type Dependency<W extends symbol> = Use<W> &
  Pick<InputAt<W, unknown>, "when"> & {
    select: (whole: unknown) => unknown;
    same: (a: unknown, b: unknown) => boolean;
  };
export interface Destination<W extends symbol> extends Use<W> {
  readonly coverage?: Span;
  readonly assign: (writes: Writes<W>, value: unknown) => void;
}
export interface Calculation<W extends symbol> {
  readonly owner: Lifetime<W>;
  readonly inputs: ReadonlyArray<Dependency<W>>;
  readonly outputs: ReadonlyArray<Destination<W>>;
  readonly evaluate: (
    sample: (use: Dependency<W>) => () => unknown,
    check: () => void,
  ) => readonly unknown[];
}

export interface CycleEdge {
  readonly owner: object;
  readonly role: PropertyKey;
  readonly target: object;
}

// Only current inputs require a producer. Follow their edges to report a
// real loop without including a downstream consumer that led to the loop.
function order<W extends symbol>(all: Map<Lifetime<W>, Calculation<W>>) {
  type Step = Calculation<W>;
  const writers = new Map<
    object,
    Array<{ step: Step; output: Destination<W> }>
  >();
  for (const step of all.values())
    for (const output of step.outputs) {
      const entries = writers.get(output.reading) ?? [];
      const conflict = entries.find((other) =>
        overlaps(output.coverage, other.output.coverage),
      );
      if (conflict)
        return {
          cause: "competing writers",
          target: output.reading,
          owners: [conflict.step.owner, step.owner],
        } as const;
      entries.push({ step, output });
      writers.set(output.reading, entries);
    }
  const done = new Map<Lifetime<W>, Step>();
  const active = new Map<Step, number>();
  const path: CycleEdge[] = [];
  const pending: Array<{ step: Step; next: number }> = [];
  function enter(step: Step) {
    active.set(step, path.length);
    pending.push({ step, next: 0 });
  }
  // Use explicit frames so a consumer-first generated assembly does not
  // need one JavaScript call frame per link.
  for (const root of all.values()) {
    if (done.has(root.owner)) continue;
    enter(root);
    for (let frame = pending.at(-1); frame; frame = pending.at(-1)) {
      const { step } = frame;
      const input = step.inputs[frame.next++];
      if (!input) {
        active.delete(step);
        done.set(step.owner, step);
        pending.pop();
        path.pop();
        continue;
      }
      if (input.when === "accepted") continue;
      const producer = writers
        .get(input.reading)
        ?.find((entry) => !entry.output.coverage)?.step;
      if (!producer)
        return {
          cause: "missing producer",
          target: input.reading,
          role: input.role,
        } as const;
      if (done.has(producer.owner)) continue;
      path.push({
        owner: step.owner,
        role: input.role,
        target: producer.owner,
      });
      const start = active.get(producer);
      if (start !== undefined)
        return {
          cause: "current dependency cycle",
          target: producer.owner,
          cycle: path.slice(start),
        } as const;
      enter(producer);
    }
  }
  return { steps: done } as const;
}

type Step<W extends symbol> = Calculation<W>;
function index<W extends symbol>(steps: Map<Lifetime<W>, Step<W>>) {
  const consumers = new Map<
    object,
    Array<{ input: Dependency<W>; step: Step<W> }>
  >();
  const writers = new Map<object, Array<Step<W>>>();
  const rank = new Map<Step<W>, number>();
  for (const step of steps.values()) {
    rank.set(step, rank.size);
    for (const input of step.inputs) {
      const entries = consumers.get(input.reading) ?? [];
      entries.push({ input, step });
      consumers.set(input.reading, entries);
    }
    for (const output of step.outputs) {
      const list = writers.get(output.reading) ?? [];
      list.push(step);
      writers.set(output.reading, list);
    }
  }
  return { rank, writers, consumers };
}

function differs<W extends symbol>(
  input: Dependency<W>,
  prior: Sample<W>,
  next: () => unknown,
  check?: () => void,
) {
  const before = prior(input)();
  check?.();
  const after = next();
  check?.();
  const a = input.select(before);
  check?.();
  const b = input.select(after);
  check?.();
  return !input.same(a, b);
}
export function dependencies<W extends symbol>() {
  let installed = new Map<Lifetime<W>, Calculation<W>>();
  let lookup = index(installed);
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
          for (const writer of lookup.writers.get(reading) ?? []) {
            if (!retiring.has(writer.owner)) due.push(writer);
          }
        for (const { input, step } of lookup.consumers.get(reading) ?? []) {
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
      let next: typeof installed | undefined;
      for (const owner of retiring)
        if (installed.has(owner)) {
          next ??= new Map(installed);
          next.delete(owner);
        }
      if (!next && !added.length) return undefined;
      const proposed = next ?? new Map(installed);
      for (const step of added) proposed.set(step.owner, step);
      const ordered = order(proposed);
      if (ordered.cause) return ordered;
      const baseline = installed;
      return {
        current: () => baseline === installed,
        publish() {
          for (const owner of retiring) {
            const step = installed.get(owner);
            if (step) ready.delete(step);
          }
          for (const step of added) ready.add(step);
          installed = ordered.steps;
          lookup = index(installed);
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
      const baseline = installed;
      let checked = snapshot.publication;
      const touched = new Set<Reading<W, unknown>>();
      function stale(target: object) {
        return { cause: "stale calculation", target } as const;
      }
      function check() {
        if (baseline !== installed) {
          for (const owner of baseline.keys())
            if (!installed.has(owner)) return stale(owner);
          for (const owner of installed.keys())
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
      const pending = work(ready, lookup.rank);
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
              for (const { input, step: consumer } of lookup.consumers.get(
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
      installed.clear();
      ready.clear();
      lookup = index(installed);
    },
  };
}
