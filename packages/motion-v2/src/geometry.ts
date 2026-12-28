import type { Bind, Operation } from "./description.js";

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
    ? symbol extends R
      ? never
      : Selection<R, D> & { readonly read: Operation<S, Value> }
    : never;

export type Attribute<S extends Selection, Value> = Reading<
  Bind<Bind<S, "representation">, "domain">,
  Value
>;
