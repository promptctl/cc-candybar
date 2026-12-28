import type { Admission, Rejection, Target, Timed } from "./binding.js";
import type { EvolutionResult, Interval } from "./description.js";

export interface Dependency {
  readonly key: PropertyKey;
  readonly target: Admission;
  readonly timing: Timed<symbol, unknown>["timing"];
}

export interface Calculation {
  readonly ref: Admission;
  readonly destinations: readonly Admission[];
  readonly inputs: readonly Dependency[];
  readonly evaluate: (
    entries: Array<[PropertyKey, unknown]>,
    prior: unknown,
    interval: Interval,
  ) =>
    | EvolutionResult<unknown, readonly unknown[]>
    | { readonly kind: "derived"; readonly output: readonly [unknown] };
}

interface Graph {
  readonly rank: ReadonlyMap<Calculation, number>;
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
      rank: new Map(),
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
    for (const destination of item.destinations) {
      const earlier = writers.get(destination);
      if (earlier)
        return {
          accepted: false,
          target: name(destination),
          requirement: "one producer",
          cause: "competing producers",
          conflicts: [name(earlier.ref), name(item.ref)],
        };
      writers.set(destination, item);
    }
  }
  const rank = new Map<Calculation, number>();
  const previous = new Map<Admission, Calculation[]>();
  const current = new Map<Admission, Calculation[]>();
  // [LAW:dataflow-not-control-flow] The pending inputs form an explicit
  // stack so the depth of an authored chain need not fit the JS call stack.
  const path = new Map<Calculation, number>();
  function enter(item: Calculation) {
    path.set(item, path.size);
    return { item, position: 0 };
  }
  for (const root of calculations) {
    if (rank.has(root)) continue;
    const stack = [enter(root)];
    for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
      const { item } = frame;
      const input = item.inputs[frame.position++];
      if (!input) {
        path.delete(item);
        rank.set(item, rank.size);
        stack.pop();
        continue;
      }
      const { target, timing, key } = input;
      const index = timing === "current" ? current : previous;
      const uses = index.get(target);
      if (uses) uses.push(item);
      else index.set(target, [item]);
      if (timing === "accepted") continue;
      const producer = writers.get(target);
      if (!producer)
        return {
          accepted: false,
          target: name(target),
          connection: name(item.ref),
          requirement: String(key),
          cause: "missing current producer",
        };
      const start = path.get(producer);
      if (start !== undefined) {
        return {
          accepted: false,
          target: name(target),
          connection: name(item.ref),
          requirement: String(key),
          cause: "current dependency cycle",
          cycle: stack.slice(start).map(({ item, position }) => {
            const edge = item.inputs[position - 1]!;
            return {
              connection: name(item.ref),
              input: edge.key,
              target: name(edge.target),
            };
          }),
        };
      }
      if (!rank.has(producer)) stack.push(enter(producer));
    }
  }
  return { rank, writers, previous, current };
}

export function replan(
  prior: Execution,
  added: readonly Calculation[],
  retired: ReadonlySet<Admission>,
  changes: Iterable<Admission>,
  name: (ref: Admission) => Target<symbol>,
): Execution | Rejection {
  let graph = prior.graph;
  if (added.length || retired.size) {
    const kept = [...graph.rank.keys()].filter(
      (item) => !retired.has(item.ref),
    );
    if (added.length || kept.length !== graph.rank.size) {
      const compiled = compile([...kept, ...added], name);
      if ("accepted" in compiled) return compiled;
      graph = compiled;
    }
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
  evaluate: (
    item: Calculation,
    changed: (target: Admission) => void,
  ) => "continuous" | "derived" | Rejection,
): Execution | Rejection {
  const { graph } = execution;
  const due = new Set(execution.due),
    next = new Set<Calculation>();
  // Set iteration visits newly added consumers once, including at joins.
  for (const item of due)
    for (const destination of item.destinations)
      for (const reader of graph.current.get(destination) ?? [])
        due.add(reader);
  const order = [...due].sort(
    (a, b) => graph.rank.get(a)! - graph.rank.get(b)!,
  );
  for (const item of order) {
    const result = evaluate(item, (target) => {
      for (const reader of graph.previous.get(target) ?? []) next.add(reader);
    });
    if (typeof result !== "string") return result;
    if (result === "continuous") next.add(item);
  }
  return { graph, due: next };
}
