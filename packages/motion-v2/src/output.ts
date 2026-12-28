import type { Lifetime, Local, Reading, Reference } from "./access.js";
import { patchOf, type Segment } from "./coverage.js";
import type { Scalar } from "./values.js";
import type { Destination } from "./order.js";

type Target<W extends symbol, T> = Reference<W, T> | Local<Reference<W, T>>;
export type Output<W extends symbol, T> = Target<W, T> | Portion<W, T>;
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
    const reading = resolve(target);
    return (
      reading && {
        owner,
        role: "output",
        exclusive: false,
        reading,
        select: (whole) => whole,
        same: Object.is,
        assign: (writes, result) => writes.set(reading, result as T),
      }
    );
  }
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
