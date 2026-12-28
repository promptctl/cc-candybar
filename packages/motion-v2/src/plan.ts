import type { Need, Tick } from "./description.js";
import { future, Calendar, type Appointment, type Input } from "./schedule.js";
import type { Admission, Rejection, Target, Timed } from "./binding.js";

export interface Dependency {
  readonly key: PropertyKey;
  readonly target: Admission;
  readonly timing: Timed<symbol, unknown>["timing"];
}

export interface Calculation {
  readonly ref: Admission;
  readonly destinations: readonly Admission[];
  readonly inputs: readonly Dependency[];
  readonly length?: number;
}

interface Graph {
  readonly rank: ReadonlyMap<Calculation, number>;
  readonly writers: ReadonlyMap<Admission, Calculation>;
  readonly previous: ReadonlyMap<Admission, ReadonlySet<Calculation>>;
  readonly current: ReadonlyMap<Admission, ReadonlySet<Calculation>>;
}

export type Reason = { readonly cause: string } & (
  | { readonly kind: "initial" | "advance" | "deadline" }
  | { readonly kind: "change" | "destination"; readonly target: Admission }
);

export interface Execution {
  readonly graph: Graph;
  readonly due: ReadonlyMap<Calculation, readonly Reason[]>;
  readonly agenda: Calendar<Calculation>;
}

export function empty(): Execution {
  return {
    graph: {
      rank: new Map(),
      writers: new Map(),
      previous: new Map(),
      current: new Map(),
    },
    due: new Map(),
    agenda: new Calendar<Calculation>(),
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
  const previous = new Map<Admission, Set<Calculation>>();
  const current = new Map<Admission, Set<Calculation>>();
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
      if (uses) uses.add(item);
      else index.set(target, new Set([item]));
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

type Needs = (item: Calculation) => readonly Need[] | undefined;
export function role(item: Calculation, key: PropertyKey) {
  return item.inputs.find(
    (input) => input.key === (typeof key === "number" ? String(key) : key),
  );
}

function interests(
  item: Calculation,
  target: Admission,
  needs: Needs,
  timing: Dependency["timing"],
) {
  const work = needs(item);
  if (!work) return ["input changed"];
  const causes: string[] = [];
  for (const need of work)
    if (need.kind === "change") {
      const input = role(item, need.input);
      if (input?.target === target && input.timing === timing)
        causes.push(need.cause);
    }
  return causes;
}

// [LAW:one-source-of-truth] A join runs once even when several inputs
// change. Keep the distinct causes until the receiving evaluation.
function combine(prior: readonly Reason[], changes: Reason[]) {
  if (!changes.length) return prior;
  const seen = new Map<Admission, Set<string>>();
  return [...prior, ...changes].filter((entry) => {
    if (entry.kind !== "change") return true;
    const found = seen.get(entry.target);
    if (found?.has(entry.cause)) return false;
    if (found) found.add(entry.cause);
    else seen.set(entry.target, new Set([entry.cause]));
    return true;
  });
}
function changedInput(target: Admission, cause: string): Reason {
  return Object.freeze({ kind: "change", target, cause });
}

interface Update {
  readonly added: readonly Calculation[];
  readonly retired: ReadonlyMap<Admission, string>;
  readonly changes: Iterable<Admission>;
  readonly scheduled: readonly Input[];
  readonly now: Tick;
  readonly step?: {
    readonly kind: "interval" | "deadline";
    readonly evaluated: ReadonlySet<Calculation>;
  };
}

export function replan(
  prior: Execution,
  name: (ref: Admission) => Target<symbol>,
  needs: Needs,
  { added, retired, changes, scheduled, now, step }: Update,
): Execution | Rejection {
  const evaluated = step?.evaluated ?? new Set<Calculation>();
  const interval = step?.kind === "interval";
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
  const due = new Map(
    [...prior.due].filter(
      ([item]) => !retired.has(item.ref) && !evaluated.has(item),
    ),
  );
  const requests: Array<Appointment<Calculation>> = [...scheduled];
  for (const item of [...added, ...evaluated]) {
    const work = needs(item);
    if (!work && !evaluated.has(item))
      due.set(item, [
        Object.freeze({ kind: "initial", cause: "initial calculation" }),
      ]);
    for (const need of work ?? []) {
      if (need.kind === "advance")
        due.set(item, [...(due.get(item) ?? []), need]);
      if (need.kind === "change" && !role(item, need.input))
        return {
          accepted: false,
          target: name(item.ref),
          requirement: String(need.input),
          cause: "unbound wait",
        };
      if (need.kind === "at") {
        const problem = future(name(item.ref), need.tick, now);
        if (problem) return problem;
        requests.push({
          kind: "deadline",
          owner: item.ref,
          item,
          tick: need.tick,
          cause: need.cause,
        });
      }
    }
  }
  // [LAW:single-enforcer] Current consumers see changes in the interval
  // itself. An edit or an instant dispatch precedes the next interval.
  const triggered = new Map<Calculation, Reason[]>();
  function invalidate(target: Admission, timing: Dependency["timing"]) {
    const index = timing === "current" ? graph.current : graph.previous;
    for (const reader of index.get(target) ?? [])
      for (const cause of interests(reader, target, needs, timing)) {
        const list = triggered.get(reader) ?? [];
        list.push(changedInput(target, cause));
        triggered.set(reader, list);
      }
  }
  for (const changed of changes) {
    const producer = graph.writers.get(changed);
    if (!interval && producer && !needs(producer)) {
      const prior = due.get(producer) ?? [];
      if (!prior.some((entry) => entry.kind === "destination"))
        due.set(producer, [
          ...prior,
          Object.freeze({
            kind: "destination",
            target: changed,
            cause: "destination edited",
          }),
        ]);
    }
    invalidate(changed, "accepted");
    if (!interval) invalidate(changed, "current");
  }
  for (const [reader, list] of triggered)
    due.set(reader, combine(due.get(reader) ?? [], list));
  return {
    graph,
    due,
    agenda: prior.agenda.update(retired, evaluated, requests),
  };
}

export function* ordered(
  execution: Execution,
  needs: Needs,
  changed: (ref: Admission) => boolean,
) {
  const { graph, due } = execution;
  const possible = new Set(due.keys());
  for (const item of possible)
    for (const destination of item.destinations)
      for (const reader of graph.current.get(destination) ?? [])
        if (interests(reader, destination, needs, "current").length)
          possible.add(reader);
  for (const item of [...possible].sort(
    (a, b) => graph.rank.get(a)! - graph.rank.get(b)!,
  )) {
    const triggers: Reason[] = [];
    const sources = new Set<Admission>();
    for (const input of item.inputs) {
      if (input.timing !== "current" || !changed(input.target)) continue;
      sources.add(input.target);
    }
    for (const target of sources)
      for (const cause of interests(item, target, needs, "current"))
        triggers.push(changedInput(target, cause));
    const reasons = combine(due.get(item) ?? [], triggers);
    if (reasons.length) yield { item, reasons };
  }
}

// [LAW:no-ambient-temporal-coupling] Installation would introduce new
// initial work and reject a retry already due on the saved tick.
export function resume(
  prior: Execution,
  ref: (old: Admission) => Admission,
): Execution {
  const items = new Map<Calculation, Calculation>();
  function item(old: Calculation) {
    const found = items.get(old);
    if (found) return found;
    const next = {
      ...old,
      ref: ref(old.ref),
      destinations: old.destinations.map(ref),
      inputs: old.inputs.map((input) => ({
        ...input,
        target: ref(input.target),
      })),
    };
    items.set(old, next);
    return next;
  }
  const { graph } = prior;
  function readers(index: Graph["current"]) {
    return new Map(
      Array.from(index, ([target, group]) => [
        ref(target),
        new Set(Array.from(group, item)),
      ]),
    );
  }
  return {
    graph: {
      rank: new Map(
        Array.from(graph.rank, ([owner, rank]) => [item(owner), rank]),
      ),
      writers: new Map(
        Array.from(graph.writers, ([target, writer]) => [
          ref(target),
          item(writer),
        ]),
      ),
      current: readers(graph.current),
      previous: readers(graph.previous),
    },
    due: new Map(
      Array.from(prior.due, ([owner, reasons]) => [
        item(owner),
        reasons.map((reason) =>
          "target" in reason
            ? Object.freeze({ ...reason, target: ref(reason.target) })
            : reason,
        ),
      ]),
    ),
    agenda: new Calendar(
      prior.agenda.requests.map((entry) =>
        entry.kind === "deadline"
          ? { ...entry, owner: ref(entry.owner), item: item(entry.item) }
          : { ...entry, owner: ref(entry.owner), target: ref(entry.target) },
      ),
    ),
  };
}
