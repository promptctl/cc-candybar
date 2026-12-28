import type { Bind, Operation, Point } from "./description.js";

// [LAW:types-are-the-program] The same position can occur on both sides of a
// seam. The selection states what its elements mean, independent of storage.
export type ElementDomain =
  | "shape"
  | "piece"
  | "point"
  | "face"
  | "corner"
  | "instance";

// [LAW:locality-or-seam] Name a domain independently of the provider's
// storage. A reader can require just the extra fields it actually uses.
export interface Selection<
  R extends symbol = symbol,
  D extends ElementDomain = ElementDomain,
> {
  readonly representation: R;
  readonly domain: D;
}

type Reading<S extends Selection, Value> =
  S extends Selection<infer R, infer D>
    ? Selection<R, D> & { readonly read: Operation<S, Value> }
    : never;

export type Attribute<S extends Selection, Value> = Reading<
  Bind<Bind<S, "representation">, "domain">,
  Value
>;

// [LAW:types-are-the-program] A seam has several faces at one position.
// Even when several representations are available, a location uses one.
export type SurfacePoint<R extends symbol> = R extends symbol
  ? {
      readonly face: Selection<R, "face"> & { readonly id: symbol };
      readonly local: Point<R>;
    }
  : never;

export type Matches<T> =
  | { readonly kind: "missing" }
  | { readonly kind: "unique"; readonly value: T }
  | { readonly kind: "shared"; readonly choices: readonly [T, T, ...T[]] };

// [LAW:composability] New faces lack ancestry. In the other direction
// the caller owns the choice among survivors, including whether to release.
export interface Partition<Source extends symbol, Result extends symbol> {
  readonly sourceAt: Operation<
    SurfacePoint<Result>,
    SurfacePoint<Source> | "new surface"
  >;
  readonly survivors: Operation<
    SurfacePoint<Source>,
    Matches<SurfacePoint<Result>>
  >;
}
