import {
  accepted,
  type InputAt,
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
    read: (values: number[]) => values[start] ?? NaN,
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

const alternate = result(
  stage.install({ id: Symbol(), initial: [1, 2] }, (v) => v.slice()),
);
const replace = Object.assign(
  (whole: number[], n: number) => [n, ...whole.slice(1)],
  { bind: "named operation" },
);
const item = {
  start: 0,
  end: 1,
  read: (values: number[]) => values[0] ?? NaN,
  replace,
};
result(stage.edit((d) => d.patch(alternate, item, 3)));
if (result(stage.read(alternate)).join() !== "3,2") throw Error("direct patch");
result(
  stage.edit((d) => {
    d.derive(
      portion(alternate, item),
      Number,
      [0],
      [accepted(total)],
      (n) => n,
    );
  }),
);
result(stage.calculate());
if (result(stage.read(alternate)).join() !== "10,2")
  throw Error("calculated patch");

for (const scenario of ["withdraw", "overwrite", "other"]) {
  const world = createWorld(Symbol());
  const order: string[] = [];
  const input = result(world.install({ id: Symbol(), initial: 2 }));
  const other = result(world.install({ id: Symbol(), initial: 0 }));
  const pending: Array<() => void> = [];
  function destination(name: string) {
    return result(
      world.admit<number>(() => ({
        read: () => 0,
        retire() {},
        prepare(next) {
          order.push("+" + name);
          pending.shift()?.();
          return {
            read: () => next,
            publish() {
              order.push("=" + name);
            },
            discard() {
              order.push("-" + name);
            },
          };
        },
      })),
    );
  }
  const a = destination("a"),
    b = destination("b");
  const [job] = result(
    world.edit((d) => {
      d.derive(a, Number, [0], [accepted(input)], (n) => n);
      return [d.derive(b, Number, [0], [accepted(input)], (n) => n)] as const;
    }),
  );
  pending.push(() => {
    if (scenario === "withdraw") result(world.withdraw(job));
    else result(world.set(scenario === "other" ? other : input, 9));
  });
  const round = world.calculate();
  if (scenario === "other") {
    if (!round.accepted || order.join() !== "+a,+b,=a,=b")
      throw Error("lost disjoint write");
  } else if (
    round.accepted ||
    round.cause !== "stale calculation" ||
    order.join() !== "+a,-a"
  )
    throw Error("stale preparation");
}

function layouts(reverse: boolean) {
  const scope = Symbol();
  const w = createWorld(scope);
  const n = result(w.install({ id: Symbol(), initial: 1 })),
    text = result(w.install({ id: Symbol(), initial: "" }));
  const pair = (v: number) => [v * 2, "two"] as const;
  const targets = reverse ? ([text, n] as const) : ([n, text] as const);
  type Choice = readonly [number, string] | readonly [string, number];
  type Args = readonly [InputAt<typeof scope, number>];
  w.edit((d) => {
    d.solve<Choice, number, [0], Args>(
      // @ts-expect-error Output positions must be safe whichever layout was supplied.
      targets,
      pair,
      [0],
      [accepted(n)],
      (v) => v,
    );
  });
}
void layouts;
