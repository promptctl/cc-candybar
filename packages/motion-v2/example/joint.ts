import {
  accepted,
  current,
  createWorld,
  portion,
} from "@promptctl/candymotion";
import { result } from "./result.js";

type Pair = readonly [number, number];
function solve([sum, gap]: Pair): Pair {
  return [(sum + gap) / 2, (sum - gap) / 2];
}
for (const refuse of [0, 1]) {
  const w = createWorld(Symbol());
  const scalar = (initial: number) =>
    result(w.install({ id: Symbol(), initial }));
  const total = scalar(10),
    difference = scalar(2),
    x = scalar(0),
    y = scalar(0);
  const observed = result(w.install({ id: Symbol(), initial: "" }));
  const variables = [x, y] as const;
  const destinations: typeof variables = Object.assign([x, y] as const, {
    *[Symbol.iterator]() {
      yield y;
      yield x;
    },
  });
  let calls = 0;
  const readings: string[] = [];
  result(
    w.edit((d) => {
      d.derive(
        observed,
        ([a, b]: Pair) => {
          const pair = [a, b].join();
          readings.push(pair);
          return pair;
        },
        ["x", "y"],
        { y: current(y), x: current(x) },
        (a, b) => [a, b],
      );
      d.solve(
        destinations,
        (data: Pair) => {
          calls++;
          return solve(data);
        },
        ["total", "diff"],
        { total: accepted(total), diff: accepted(difference) },
        (a, b) => [a, b],
      );
    }),
  );
  const competing = w.edit((d) => {
    d.derive(y, Number, [0], [accepted(x)], (n) => n);
  });
  if (competing.accepted || competing.cause !== "competing writers")
    throw Error("overlapping advance");
  function expect(count: number, a: number, b: number) {
    if (
      calls !== count ||
      result(w.read(x)) !== a ||
      result(w.read(y)) !== b ||
      result(w.read(observed)) !== [a, b].join()
    )
      throw Error("partial joint result");
  }
  result(w.calculate());
  expect(1, 6, 4);
  const limit = result(
    w.connect([{ role: "bounded", accepts: (value: number) => value <= 6 }], {
      bounded: variables[refuse],
    }),
  );
  result(w.set(total, 16));
  const before = w.revision;
  const rejected = w.calculate();
  if (
    rejected.accepted ||
    rejected.cause !== "incompatible endpoint" ||
    w.revision !== before
  )
    throw Error("failed solution committed");
  expect(2, 6, 4);
  result(w.withdraw(limit));
  result(w.calculate());
  expect(3, 9, 7);
  if (readings.join(";") !== "6,4;9,7;9,7") throw Error("mixed results");
}
const stage = createWorld(Symbol());
const total = result(stage.install({ id: Symbol(), initial: 10 }));
const rows = result(
  stage.install({ id: Symbol(), initial: [0, 0] }, (v) => v.slice()),
);
function column(start: number) {
  return portion(rows, {
    start,
    end: start + 1,
    replace(values: number[], n: number) {
      values[start] = n;
      return values;
    },
  });
}
function combined(index: number) {
  return stage.edit((d) => {
    d.solve(
      [column(0), column(index)],
      solve,
      [0],
      [accepted(total)],
      (sum) => [sum, 2],
    );
  });
}
const duplicate = combined(0);
if (duplicate.accepted || duplicate.cause !== "competing writers")
  throw Error("overlap within solution");
result(combined(1));
result(stage.calculate());
if (result(stage.read(rows)).join() !== "6,4") throw Error("disjoint solution");
function invalid() {
  stage.edit((d) => {
    const label = d.install({ id: Symbol(), initial: "" });
    const read = () => [10, 2] as const;
    // @ts-expect-error The second result is numeric.
    d.solve([total, label], solve, [0], [accepted(total)], read);
    // @ts-expect-error Both results require a destination.
    d.solve([total], solve, [0], [accepted(total)], read);
  });
}
void invalid;
