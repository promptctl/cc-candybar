import type { Exchange } from "./evolution.js";
import type {
  Identity,
  Lifetime,
  Local,
  Reading,
  Reference,
} from "./access.js";
import { patchOf, type Segment } from "./coverage.js";
import type { Scalar } from "./values.js";
import type { Use } from "./requirements.js";
import type { Span } from "./coverage.js";
import type { Writes } from "./writes.js";
export interface Measurement<W extends symbol> extends Use<W> {
  readonly select: (whole: unknown) => unknown;
  readonly same: (a: unknown, b: unknown) => boolean;
}
interface Members<T> {
  readonly has: (sample: T, id: symbol) => boolean;
  readonly exchanges: (sample: T) => ReadonlyArray<Exchange<symbol, symbol>>;
}
export interface Destination<W extends symbol> extends Measurement<W> {
  readonly members?: Members<unknown>;
  readonly coverage?: Span;
  readonly recordsLoads?: true;
  readonly assign: (writes: Writes<W>, value: unknown) => void;
}

export interface OutputBinding<W extends symbol> {
  readonly target: Identity<W>;
  readonly coverage?: Span;
}
// Keep the logical range and the ordered target, never the provider's patch.
export function destinations<W extends symbol>(
  outputs: ReadonlyArray<Destination<W>>,
): ReadonlyArray<OutputBinding<W>> {
  return outputs.map(({ reading, coverage }) => ({
    target: reading,
    coverage: coverage && { start: coverage.start, end: coverage.end },
  }));
}
type Target<W extends symbol, T> = Reference<W, T> | Local<Reference<W, T>>;
export type Output<W extends symbol, T> =
  | (Target<W, T> & ([T] extends [Scalar] ? unknown : never))
  | Portion<W, T>;
type Resolve<W extends symbol> = <R extends Reading<W, unknown>>(
  input: R | Local<R>,
) => R | undefined;

declare const value: unique symbol;
const bindOutput = Symbol.for("@promptctl/candymotion/output");
// The admission and replacement operation are inseparable. A reader of
// this selection cannot apply the patch to a different quantity.
export class Portion<W extends symbol, T> {
  // Solvers write T and submission checks read T, including before the
  // first solve. A wider destination cannot promise a narrower reading.
  declare readonly [value]: (next: T) => readonly [W, T];
  declare private readonly destination: void;
  readonly [bindOutput]: (
    owner: Lifetime<W>,
    resolve: Resolve<W>,
  ) => Destination<W> | undefined;
  constructor(
    bind: (
      owner: Lifetime<W>,
      resolve: Resolve<W>,
    ) => Destination<W> | undefined,
  ) {
    this[bindOutput] = bind;
    Object.freeze(this);
  }
  static destination<W extends symbol, T>(
    target: Output<W, T>,
    owner: Lifetime<W>,
    resolve: Resolve<W>,
  ): Destination<W> | undefined {
    if (bindOutput in target) return target[bindOutput](owner, resolve);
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
  members?: Members<NoInfer<T>>,
) {
  return selectedWhole(target, same, members, false);
}

// Only the flight solver issues load evidence on its complete outputs.
export function wholeWithLoads<W extends symbol, T>(
  target: Target<W, T>,
  same: (a: NoInfer<T>, b: NoInfer<T>) => boolean,
  members: Members<NoInfer<T>>,
) {
  return selectedWhole(target, same, members, true);
}

function selectedWhole<W extends symbol, T>(
  target: Target<W, T>,
  same: (a: NoInfer<T>, b: NoInfer<T>) => boolean,
  members: Members<NoInfer<T>> | undefined,
  recordsLoads: boolean,
) {
  const has = members?.has,
    exchanges = members?.exchanges;
  return new Portion<W, T>((owner, resolve) => {
    const output = entire(target, same, owner, resolve);
    if (!output) return output;
    const selected = recordsLoads
      ? { ...output, recordsLoads: true as const }
      : output;
    if (!has || !exchanges) return selected;
    return {
      ...selected,
      members: {
        has: (sample, id) => Reflect.apply(has, members, [sample as T, id]),
        exchanges: (sample) => Reflect.apply(exchanges, members, [sample as T]),
      },
    };
  });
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
