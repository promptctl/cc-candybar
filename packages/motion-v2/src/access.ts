declare const scope: unique symbol;
declare const authority: unique symbol;

// [LAW:types-are-the-program] An issued reference can be passed with only
// the authority needed by its recipient. Resolution preserves that restriction.
export class Access<W extends symbol, Use> {
  declare private readonly admission: void;
  declare readonly [scope]: W;
  declare readonly [authority]: Use;
}

export interface Read<T> {
  readonly read: () => T;
}
export interface Retire {
  readonly retire: () => undefined;
}
export interface Stored<T> extends Read<T> {
  readonly prepare: (next: T) => Read<T> & {
    readonly publish: () => undefined;
  };
}

// A provider resolves the member at use time, including after relocation.
// Preparation leaves live data alone. Publish and retire complete synchronously.
export type Location<T> = Stored<T> & Retire;

export type Reading<W extends symbol, T> = Access<W, Read<T>>;
export type Lifetime<W extends symbol> = Access<W, Retire>;
export type Reference<W extends symbol, T> = Access<W, Location<T>>;
