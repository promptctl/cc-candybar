import { accepted, current, createWorld } from "@promptctl/candymotion";
import { result } from "./result.js";

type Pair = readonly [number, number];
const difference = ([left, right]: Pair) => left - right;
const left = Symbol("operand"),
  right = Symbol("operand");
for (const reverse of [true, false])
  for (const swap of [true, false]) {
    const world = createWorld(Symbol());
    const [symbolic, positional] = result(
      world.edit((d) => {
        const scalar = (initial: number) =>
          d.install({ id: Symbol(), initial });
        const supplied = scalar(5),
          a = scalar(0),
          b = scalar(0),
          sym = scalar(0),
          tuple = scalar(0);
        const reduce = () => {
          const inputs = { [right]: current(b), [left]: current(a) };
          d.derive(
            sym,
            difference,
            swap ? [right, left] : [left, right],
            inputs,
            (x, y) => [x, y],
          );
          d.derive(
            tuple,
            difference,
            swap ? [1, 0] : [0, 1],
            [current(a), current(b)],
            (x, y) => [x, y],
          );
        };
        const seven = () =>
          d.derive(
            a,
            (x: number) => x + 2,
            [0],
            [accepted(supplied)],
            (v) => v,
          );
        const two = () =>
          d.derive(
            b,
            (x: number) => x - 3,
            [0],
            [accepted(supplied)],
            (v) => v,
          );
        if (reverse) {
          reduce();
          two();
          seven();
        } else {
          seven();
          two();
          reduce();
        }
        return [sym, tuple] as const;
      }),
    );
    result(world.calculate());
    const expected = swap ? -5 : 5;
    if (
      result(world.read(symbolic)) !== expected ||
      result(world.read(positional)) !== expected
    )
      throw Error("declared operands out of order");
  }

// A provider can change the selected row between declarations. Each
// operation must keep the row and order it selected.
const w = createWorld(Symbol());
const value = (initial: number) => result(w.install({ id: Symbol(), initial }));
const first = value(7),
  second = value(2),
  x = value(0),
  y = value(0);
let a = first,
  b = second;
let reads = 0;
const pair = {
  get a() {
    reads++;
    return accepted(a);
  },
  get b() {
    reads++;
    return accepted(b);
  },
  get extra(): never {
    throw Error("unused");
  },
};
result(
  w.edit((d) => {
    d.derive(x, difference, ["a", "b"], pair, (l, r) => [l, r]);
    [a, b] = [b, a];
    d.derive(y, difference, ["a", "b"], pair, (l, r) => [l, r]);
  }),
);
result(w.calculate());
if (reads !== 4 || result(w.read(x)) !== 5 || result(w.read(y)) !== -5)
  throw Error("row selection");

const description = result(w.install({ id: Symbol(), initial: "units" }));
const formatted = result(w.install({ id: Symbol(), initial: "" }));
const render = ([count, unit]: readonly [number, string]) => count + " " + unit;
const format = (count: number, unit: string) => [count, unit] as const;
const query = result(
  w.bind(
    render,
    [left, right],
    { [right]: description, [left]: first },
    format,
  ),
);
result(
  w.edit((d) => {
    d.derive(
      formatted,
      render,
      [left, right],
      { [right]: accepted(description), [left]: accepted(first) },
      format,
    );
  }),
);
result(w.calculate());
if (
  result(w.read(formatted)) !== "7 units" ||
  result(w.evaluate(query)) !== "7 units"
)
  throw Error("mixed order");
function invalid() {
  w.edit((d) => {
    const inputs = { [right]: accepted(description), [left]: accepted(first) };
    // @ts-expect-error The two positions have different value types.
    d.derive(formatted, render, [right, left], inputs, format);
  });
}
void invalid;
