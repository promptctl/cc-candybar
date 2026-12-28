import type { Lifetime, Local, Reading, Reference } from "./access.js";
import { patchOf, type Segment } from "./coverage.js";
import type { Scalar } from "./values.js";
import type { Destination } from "./order.js";

type Target<W extends symbol, T> = Reference<W, T> | Local<Reference<W, T>>;
export type Output<W extends symbol, T> =
  | (Target<W, T> & ([T] extends [Scalar] ? unknown : never))
  | Portion<W, T>;
type Resolve<W extends symbol> = <R extends Reading<W, unknown>>(
  input: R | Local<R>,
) => R | undefined;

declare const value: unique symbol;
// The admission and replacement operation are inseparable. A reader of
// this selection cannot apply the patch to a different quantity.
export class Portion<W extends symbol, T> {
  declare readonly [value]: (next: T) => W;
  readonly #bind: (
    owner: Lifetime<W>,
    resolve: Resolve<W>,
  ) => Destination<W> | undefined;
  constructor(
    bind: (
      owner: Lifetime<W>,
      resolve: Resolve<W>,
    ) => Destination<W> | undefined,
  ) {
    this.#bind = bind;
  }
  static destination<W extends symbol, T>(
    target: Output<W, T>,
    owner: Lifetime<W>,
    resolve: Resolve<W>,
  ): Destination<W> | undefined {
    if (target instanceof Portion) return target.#bind(owner, resolve);
    return entire<W, T>(target, Object.is, owner, resolve);
  }
}

function entire<W extends symbol, T>(
  target: Target<W, T>,
  same: (a: T, b: T) => boolean,
  owner: Lifetime<W>,
  resolve: Resolve<W>,
): Destination<W> | undefined {
  const reading = resolve(target);
  return (
    reading && {
      owner,
      role: "output",
      exclusive: false,
      reading,
      select: (value) => value,
      same: (a, b) => same(a as T, b as T),
      assign: (writes, result) => writes.set(reading, result as T),
    }
  );
}
export function whole<W extends symbol, T>(
  target: Target<W, T>,
  same: (a: NoInfer<T>, b: NoInfer<T>) => boolean,
) {
  return new Portion<W, T>((owner, resolve) =>
    entire(target, same, owner, resolve),
  );
}
export function portion<W extends symbol, Whole, T>(
  target: Target<W, Whole>,
  segment: Segment<NoInfer<Whole>, T>,
  ...comparison: [T] extends [Scalar] ? [] : [same: (a: T, b: T) => boolean]
) {
  const selected = patchOf(segment);
  const read = segment.read;
  const same = comparison[0] ?? Object.is;
  return new Portion<W, T>((owner, resolve) => {
    const reading = resolve(target);
    return (
      reading && {
        owner,
        role: "output",
        exclusive: false,
        reading,
        coverage: selected,
        select: (whole) => Reflect.apply(read, segment, [whole]),
        same: (a, b) => same(a as T, b as T),
        assign: (writes, next) => writes.patch(reading, selected, next as T),
      }
    );
  });
}
