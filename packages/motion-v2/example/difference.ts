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
