// What a peer of another build sent where the wire grows, that this build
// has no form for. [LAW:types-are-the-program] Only the parse makes these
// (./wire-read.ts): a build sends only the forms it has, so a consumer
// answers one as what another build asked, by name, and the rest of its
// line is read.

// [LAW:one-source-of-truth] The tag value an unknown form carries in place
// of the one it was sent with. The generator refuses a known form with this
// tag in a union the wire grows by, so the value names only the unknown form.
export const UNKNOWN_TAG = "unknown";

// The mark every unknown form the parse makes carries, naming the tag it
// stands in for. It is a symbol, so JSON never carries one in and a walk of
// a parsed value finds each (./unknowns-in.ts).
export const UNKNOWN = Symbol("an unknown form");

// The fields an unknown form has besides the ones every form of its union
// shares. [LAW:single-enforcer] The parse's one constructor of them
// (./wire-read.ts) is typed by this, so a field renamed here is renamed there
// or fails to compile, and the generator reads the names from it.
export interface UnknownOwn {
  // The tag it carried.
  readonly named: string;
}

// An item of a tagged union the wire grows by, whose tag names no form this
// build has. It holds the fields every form shares.
export type Unknown<
  Shared extends object = Record<never, never>,
  Tag extends string = "kind",
> = Shared & { readonly [K in Tag]: typeof UNKNOWN_TAG } & UnknownOwn & {
    readonly [UNKNOWN]: Tag;
  };

// A record the wire grows by fields: the fields it carried that this build
// has none of, by name. The fields it has are read as ever.
export const UNKNOWN_FIELDS = Symbol("unknown fields");
export interface Grows {
  readonly [UNKNOWN_FIELDS]?: readonly [string, ...string[]];
}

// A record that once carried the fields `K` names. A peer of a build that
// still has one sends it, and the read drops it: nothing in this build does
// what the field asked, so refusing the line would break every pairing with
// that build over a field that asks for nothing.
// [LAW:types-are-the-program] The mark is a type alone and the record
// declares no such field, so no code of this build sends one or reads one.
export declare const RETIRED_FIELDS: unique symbol;
export interface Retires<K extends string> {
  readonly [RETIRED_FIELDS]?: K;
}

// [LAW:single-enforcer] The one sentence an item this build has no form for
// is said in, whichever side met it and whatever it is.
export const noFormFor = (
  side: "daemon" | "renderer",
  what: string,
  named: string,
): string => `this ${side} has no ${what} ${JSON.stringify(named)}`;
