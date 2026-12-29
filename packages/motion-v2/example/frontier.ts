import {
  createWorld,
  restore,
  accepted,
  current,
  whole,
  portion,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const scope = Symbol("mill"),
  version = "mill-1",
  exact = { version, guarantee: "exact" } as const;
const id = Symbol(),
  timesTwo = (n: number) => 2 * n;
const copy = (row: number[]) => row.slice();
const cell = (start: number) => ({
  start,
  end: start + 1,
  read: (row: number[]) => row[start]!,
  replace(row: number[], value: number) {
    const changed = copy(row);
    changed[start] = value;
    return changed;
  },
});
for (const mode of ["sleep", "advance", "return", "retry"] as const) {
  const source = createWorld(scope);
  const x = result(source.install({ id, initial: 3 }));
  const middle = result(
    source.install({ id, initial: [0, 22] }, { exact: copy }),
  );
  const end = result(source.install({ id, initial: 0 }));
  const next = (n: number) => n + 1;
  const row = (n: number) => [timesTwo(n), 22];
  const same = (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1];
  let fail = false;
  const select = (row: number[]) => {
    if (fail) throw Error("offline");
    return row[0]!;
  };
  const [producer, reader] = result(
    source.edit(
      (d) =>
        [
          d.derive(
            whole(middle, same),
            row,
            ["width"],
            { width: accepted(x) },
            (n) => n,
          ),
          d.derive(end, next, [0], [current(middle, select)], (n) => n),
        ] as const,
    ),
  );
  result(source.calculate());
  if (result(source.read(end)) !== 7 || source.needsCalculation)
    throw Error("initial chain");
  if (mode !== "sleep") {
    if (mode === "advance") result(source.set(x, 4));
    result(source.set(middle, [8, 22]));
  }
  if (mode === "retry") {
    fail = true;
    if (source.calculate().accepted) throw Error("comparison should fail");
    fail = false;
  }
  const saved = result(source.checkpoint(exact));
  let calls = 0;
  function branch(change?: "when" | "coverage") {
    return restore(saved, scope, version, (d, pair) => {
      const c = pair(end, d.install({ id, initial: 0 }));
      const b = pair(
        middle,
        d.install({ id, initial: [0, 0] }, { exact: copy }),
      );
      const a = pair(x, d.install({ id, initial: 0 }));
      const job = pair(
        reader,
        d.derive(
          c,
          (n: number) => {
            calls++;
            return next(n);
          },
          [0],
          [change === "when" ? accepted(b, select) : current(b, select)],
          (n) => n,
        ),
      );
      const writer = pair(
        producer,
        change === "coverage"
          ? d.derive(
              portion(b, cell(1)),
              timesTwo,
              ["width"],
              { width: accepted(a) },
              (n) => n,
            )
          : d.derive(
              whole(b, same),
              row,
              ["width"],
              { width: accepted(a) },
              (n) => n,
            ),
      );
      return [a, b, c, writer, job];
    });
  }
  for (const change of ["when", "coverage"] as const) {
    const refused = branch(change);
    if (
      refused.accepted ||
      refused.target !== (change === "when" ? reader : producer)
    )
      throw Error("changed graph");
  }
  const {
    world,
    bindings: [a, b, c, writer, job],
  } = result(branch());
  const [first, second] = result(world.inspect()).work;
  const trigger = first?.trigger;
  if (
    first?.owner !== writer ||
    second?.owner !== job ||
    second.trigger ||
    calls
  )
    throw Error("reinstalled work");
  if (
    mode === "advance"
      ? trigger?.kind !== "input" || trigger.endpoint !== a
      : mode === "sleep"
        ? trigger
        : trigger?.kind !== "override" || trigger.target !== b
  )
    throw Error("lost pending cause");
  result(source.calculate());
  const uninterrupted = result(source.read(end));
  result(source.dispose());
  result(world.calculate());
  const expected = mode === "advance" ? 9 : 7;
  if (
    uninterrupted !== expected ||
    world.needsCalculation ||
    result(world.read(c)) !== expected ||
    result(world.read(b)).join() !== [expected - 1, 22].join() ||
    // Exact storage can reissue the old width after a refused comparison.
    // A retry with no width change must not run the reader.
    calls !== (mode === "advance" ? 1 : 0)
  )
    throw Error("wrong continuation " + mode);
  const extra = result(world.install({ id, initial: 0 }));
  result(
    world.edit((d) => {
      d.derive(extra, timesTwo, [0], [accepted(a)], (n) => n);
    }),
  );
  if (
    !world.needsCalculation ||
    result(world.inspect()).work[2]?.trigger?.kind !== "installed"
  )
    throw Error("new work mistaken for saved work");
  result(world.calculate());
  if (result(world.read(extra)) !== expected - 1 || world.needsCalculation)
    throw Error("new reader");
  result(world.dispose());
}

const callbacks = createWorld(scope);
const signal = result(callbacks.install({ id, initial: 0 }));
type Mixed = number | (() => number);
const run = () => callbacks.revision;
const stored = result(
  callbacks.install<Mixed>({ id, initial: 0 }, { exact: (v) => v }),
);
const sample = result(callbacks.install({ id, initial: 0 }));
result(
  callbacks.edit((d) => {
    d.derive(
      whole(stored, Object.is),
      (n: number): Mixed => n || run,
      [0],
      [accepted(signal)],
      (n) => n,
    );
    d.derive(
      sample,
      (n: number) => n,
      [0],
      [current(stored, (v) => (typeof v === "number" ? v : 0))],
      (n) => n,
    );
  }),
);
result(callbacks.calculate());
result(callbacks.set(signal, 1));
result(callbacks.set(stored, 1));
const failed = callbacks.checkpoint(exact);
if (
  failed.accepted ||
  failed.target !== stored ||
  failed.cause !== "continuation unavailable"
)
  throw Error("retained callback in prior sample");
result(callbacks.dispose());

// The source may actually be named "output". Its name cannot determine
// the order of the joint destinations or the ranges they cover.
const split = (n: number) => [n, -n] as const;
for (const reversed of [false, true]) {
  const stage = createWorld(scope);
  const rows = { id, initial: [0, 0, 0] };
  const [x, y, power, solver] = result(
    stage.edit((d) => {
      const x = d.install(rows, { exact: copy }),
        y = d.install(rows, { exact: copy });
      const power = d.install({ id, initial: 2 });
      const first = portion(reversed ? y : x, cell(1)),
        second = portion(reversed ? x : y, cell(2));
      return [
        x,
        y,
        power,
        d.solve(
          [first, second],
          split,
          ["output"],
          { output: accepted(power) },
          (n) => n,
        ),
      ] as const;
    }),
  );
  const saved = result(stage.checkpoint(exact));
  result(stage.dispose());
  function resume(wrong: boolean) {
    return restore(saved, scope, version, (d, pair) => {
      const b = pair(y, d.install(rows, { exact: copy })),
        a = pair(x, d.install(rows, { exact: copy })),
        input = pair(power, d.install({ id, initial: 0 }));
      if (pair.endpoint(solver, "output") !== power)
        throw Error("masked input");
      const outputs = pair.outputs(solver);
      function bind(i: number) {
        const output = outputs[i];
        if (
          !output?.coverage ||
          output.coverage.end !== output.coverage.start + 1
        )
          throw Error("missing column");
        return portion(
          (output.target === x) !== wrong ? a : b,
          cell(output.coverage.start),
        );
      }
      pair(
        solver,
        d.solve(
          [bind(0), bind(1)],
          split,
          ["output"],
          { output: accepted(input) },
          (n) => n,
        ),
      );
      return [a, b] as const;
    });
  }
  const swapped = resume(true);
  if (swapped.accepted || swapped.target !== solver)
    throw Error("swapped output");
  const {
    world,
    bindings: [a, b],
  } = result(resume(false));
  result(world.calculate());
  if (
    result(world.read(reversed ? b : a)).join() !== "0,2,0" ||
    result(world.read(reversed ? a : b)).join() !== "0,0,-2"
  )
    throw Error("joint layout");
  result(world.dispose());
}
