// What a peer of another build sent where the wire grows, that this build
// has no form for. [LAW:types-are-the-program] Only the parse makes these
// (./wire-read.ts): a build sends only the forms it has, so a consumer
// answers one as what another build asked, by name, and the rest of its
// line is read.

declare const UNKNOWN: unique symbol;

// An item of a tagged union the wire grows by, whose tag names no form this
// build has. It holds the fields every form shares.
export type Unknown<
  Shared extends object = Record<never, never>,
  Tag extends string = "kind",
> = Shared & { readonly [K in Tag]: "unknown" } & {
  // The tag it carried.
  readonly named: string;
  readonly [UNKNOWN]: Tag;
};

// A record the wire grows by fields: the fields it carried that this build
// has none of, by name. The fields it has are read as ever.
export const UNKNOWN_FIELDS = Symbol("unknown fields");
export interface Grows {
  readonly [UNKNOWN_FIELDS]?: readonly [string, ...string[]];
}
