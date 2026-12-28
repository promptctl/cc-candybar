import type { Admission, Rejection, Target } from "./binding.js";
import type { Operation } from "./description.js";

export interface Dependency {
  readonly key: PropertyKey;
  readonly target: Admission;
  readonly timing: "accepted" | "current";
}

export interface Calculation {
  readonly ref: Admission;
  readonly destination: Admission;
  readonly inputs: readonly Dependency[];
  readonly evaluate: Operation<Array<[PropertyKey, unknown]>, unknown>;
}

interface Graph {
  readonly order: readonly Calculation[];
  readonly writers: ReadonlyMap<Admission, Calculation>;
  readonly previous: ReadonlyMap<Admission, readonly Calculation[]>;
  readonly current: ReadonlyMap<Admission, readonly Calculation[]>;
}

export interface Execution {
  readonly graph: Graph;
  readonly due: ReadonlySet<Calculation>;
}

export function empty(): Execution {
  return {
    graph: {
      order: [],
      writers: new Map(),
      previous: new Map(),
      current: new Map(),
    },
    due: new Set(),
  };
}

function compile(
  calculations: readonly Calculation[],
  name: (ref: Admission) => Target<symbol>,
): Graph | Rejection {
  // [LAW:one-source-of-truth] Two selections can name the same destination.
  // Resolve by admission before deriving any ordering.
  const writers = new Map<Admission, Calculation>();
  for (const item of calculations) {
    const earlier = writers.get(item.destination);
    if (earlier)
      return {
        accepted: false,
        target: name(item.destination),
        requirement: "one producer",
        cause: "competing producers",
        conflicts: [name(earlier.ref), name(item.ref)],
      };
    writers.set(item.destination, item);
  }
  const order: Calculation[] = [];
  const previous = new Map<Admission, Calculation[]>();
  const current = new Map<Admission, Calculation[]>();
  const visiting = new Set<Calculation>(),
    complete = new Set<Calculation>();
  // [LAW:dataflow-not-control-flow] An accepted input is already available.
  // Only a current input has to follow a producer in this round.
  function visit(item: Calculation): Rejection | undefined {
    if (complete.has(item)) return undefined;
    visiting.add(item);
    for (const { target, timing, key } of item.inputs) {
      const index = timing === "current" ? current : previous;
      const uses = index.get(target);
      if (uses) uses.push(item);
      else index.set(target, [item]);
      if (timing === "accepted") continue;
      const producer = writers.get(target);
      if (!producer || visiting.has(producer))
        return {
          accepted: false,
          target: name(target),
          connection: name(item.ref),
          requirement: String(key),
          cause: producer
            ? "current dependency cycle"
            : "missing current producer",
          conflicts: producer
            ? [name(item.ref), name(producer.ref)]
            : undefined,
        };
      const issue = visit(producer);
      if (issue) return issue;
    }
    visiting.delete(item);
    complete.add(item);
    order.push(item);
    return undefined;
  }
  for (const item of calculations) {
    const issue = visit(item);
    if (issue) return issue;
  }
  return { order, writers, previous, current };
}

export function replan(
  prior: Execution,
  added: readonly Calculation[],
  retired: ReadonlySet<Admission>,
  changes: Iterable<Admission>,
  name: (ref: Admission) => Target<symbol>,
): Execution | Rejection {
  let graph = prior.graph;
  if (
    added.length ||
    (retired.size && graph.order.some((item) => retired.has(item.ref)))
  ) {
    const compiled = compile(
      [...graph.order.filter((item) => !retired.has(item.ref)), ...added],
      name,
    );
    if ("accepted" in compiled) return compiled;
    graph = compiled;
  }
  const due = new Set([...prior.due].filter((item) => !retired.has(item.ref)));
  for (const item of added) due.add(item);
  for (const changed of changes) {
    const producer = graph.writers.get(changed);
    if (producer) due.add(producer);
    for (const reader of graph.previous.get(changed) ?? []) due.add(reader);
  }
  return { graph, due };
}

// [LAW:no-ambient-temporal-coupling] A round starts from accepted inputs.
// A changed result can make a previous-value reader due on the next round.
export function calculate(
  execution: Execution,
  read: (input: Dependency) => unknown,
  write: (ref: Admission, value: unknown) => void,
): Execution {
  const { graph } = execution;
  const due = new Set(execution.due),
    next = new Set<Calculation>();
  for (const item of graph.order) {
    if (!due.has(item)) continue;
    const values = item.inputs.map((input): [PropertyKey, unknown] => [
      input.key,
      read(input),
    ]);
    write(item.destination, item.evaluate(values));
    for (const reader of graph.current.get(item.destination) ?? [])
      due.add(reader);
    for (const reader of graph.previous.get(item.destination) ?? [])
      next.add(reader);
  }
  return { graph, due: next };
}
