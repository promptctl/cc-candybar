// The reads the generated wire parse is made of (./wire-parse.generated.ts):
// each takes a value as JSON delivered it and returns it as its type, or
// throws `WireUnread` saying what it found and where. Nothing here guesses or
// defaults: a value either is what its type says or the line is not read.
//
// [LAW:parse-dont-validate] Every read returns the typed value it checked,
// so no caller holds a value that was checked but kept as `unknown`. The
// steps a read is made of (a record's fields, a tuple's items) return what a
// read then checks.

import { isPlainObject } from "../config/loader/validate-core.js";
import {
  UNKNOWN,
  UNKNOWN_FIELDS,
  type Grows,
  type UnknownOwn,
} from "./unknown.js";

export { UNKNOWN_TAG } from "./unknown.js";

// A key that is data rather than a field the type declares: a record's key.
// Its position names it where the data is withheld.
interface DataKey {
  readonly key: string;
  readonly position: number;
}

// A step of a path from a line's root: a field the type declares, an index,
// or a data key.
export type Step = string | number | DataKey;

// [LAW:no-silent-failure] Where in a line a read failed, from the line's
// root, and what it found there: the whole of what a refusal says.
export class WireUnread extends Error {
  constructor(
    readonly path: readonly Step[],
    readonly reason: string,
  ) {
    super(
      `${spelledPath(path, (step, i) => named(step.key, i)) || "the line"}: ${reason}`,
    );
    this.name = "WireUnread";
  }

  // Where the read failed in the type's own words: its declared fields, list
  // indices, and a data key by position. A recording is shared to be
  // replayed, and its keys can be private, so a replay says this and leaves
  // the reason, which quotes what it found, to the line.
  get where(): string {
    return wherePath(this.path) || "the line";
  }
}

const named = (name: string, i: number): string =>
  /^[A-Za-z_$][\w$]*$/.test(name)
    ? `${i === 0 ? "" : "."}${name}`
    : `[${JSON.stringify(name)}]`;

const spelledPath = (
  path: readonly Step[],
  dataKey: (step: DataKey, i: number) => string,
): string =>
  path
    .map((step, i) =>
      typeof step === "number"
        ? `[${step}]`
        : typeof step === "string"
          ? named(step, i)
          : dataKey(step, i),
    )
    .join("");

// [LAW:single-enforcer] A path as anything shared may name it: declared
// fields and indices by name, a data key by its position. Empty at the root.
export const wherePath = (path: readonly Step[]): string =>
  spelledPath(path, (step) => `[key ${step.position + 1}]`);

// A data key of a record, at its position among the record's keys.
export const dataKey = (key: string, position: number): Step => ({
  key,
  position,
});

// What a value is, said the way a refusal names it.
const found = (value: unknown): string =>
  value === undefined
    ? "nothing"
    : value === null
      ? "null"
      : Array.isArray(value)
        ? "a list"
        : typeof value === "object"
          ? "an object"
          : typeof value === "string"
            ? `string ${JSON.stringify(value)}`.slice(0, 80)
            : `${typeof value} ${String(value)}`;

export const unread = (reason: string): never => {
  throw new WireUnread([], reason);
};

// [LAW:single-enforcer] The one place a step is added to a failure's path:
// a read below `step` failed, so the failure is at `step` and then below.
const within = (thrown: unknown, step: Step): never => {
  if (thrown instanceof WireUnread)
    throw new WireUnread([step, ...thrown.path], thrown.reason);
  throw thrown;
};

export type Read<T> = (value: unknown) => T;

// [LAW:single-enforcer] A read whose refusal is a value: what `read` makes of
// `value`, or what `refused` makes of why it could not. Only a refusal is
// caught; any other throw is a defect and goes on.
export const readOr = <T, F>(
  read: Read<T>,
  value: unknown,
  refused: (unread: WireUnread) => F,
): T | F => {
  try {
    return read(value);
  } catch (thrown) {
    if (!(thrown instanceof WireUnread)) throw thrown;
    return refused(thrown);
  }
};

// A line's JSON, as a refusal at the line's root when it is not JSON.
export const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return unread(`is not JSON: ${text.slice(0, 80)}`);
  }
};

// [LAW:parse-dont-validate] A line read whole: its JSON, then its type.
export const lineOf =
  <T>(read: Read<T>) =>
  (text: string): T =>
    read(jsonOf(text));

export const string: Read<string> = (value) =>
  typeof value === "string"
    ? value
    : unread(`expected a string, found ${found(value)}`);

// [LAW:types-are-the-program] A finite number: JSON spells no Infinity, but
// its parse makes one of a literal too large for a double (`1e400`), and an
// instant or a count at Infinity is never reached.
export const number: Read<number> = (value) =>
  typeof value === "number" && Number.isFinite(value)
    ? value
    : unread(`expected a finite number, found ${found(value)}`);

export const boolean: Read<boolean> = (value) =>
  typeof value === "boolean"
    ? value
    : unread(`expected true or false, found ${found(value)}`);

export const nothing: Read<null> = (value) =>
  value === null ? null : unread(`expected null, found ${found(value)}`);

export const literal =
  <const T extends string | number | boolean>(expected: T): Read<T> =>
  (value) =>
    value === expected
      ? expected
      : unread(`expected ${JSON.stringify(expected)}, found ${found(value)}`);

export const oneOf =
  <const T extends ReadonlyArray<string | number | boolean>>(
    ...expected: T
  ): Read<T[number]> =>
  (value) =>
    (expected as readonly unknown[]).includes(value)
      ? (value as T[number])
      : unread(
          `expected one of ${expected.map((e) => JSON.stringify(e)).join(", ")}, found ${found(value)}`,
        );

const objectOf = (value: unknown): Readonly<Record<string, unknown>> =>
  isPlainObject(value)
    ? value
    : unread(`expected an object, found ${found(value)}`);

// A record's fields when its type names every one: a field this build
// cannot honor would otherwise be dropped unsaid, so one it does not name is
// refused. That field is a word of another build's contract, not data, so
// the refusal names it.
export const closedFields = (
  value: unknown,
  declared: ReadonlySet<string>,
): Readonly<Record<string, unknown>> => {
  const object = objectOf(value);
  for (const key of Object.keys(object))
    if (!declared.has(key)) within(new WireUnread([], "no such field"), key);
  return object;
};

// A record's fields when its type also takes keys it does not name: those
// are read by `rest`, or named by `unknownFields`.
export const openFields = (value: unknown): Readonly<Record<string, unknown>> =>
  objectOf(value);

export const field = <T>(
  object: Readonly<Record<string, unknown>>,
  key: string,
  read: Read<T>,
): T => {
  if (!Object.hasOwn(object, key))
    return within(new WireUnread([], "missing"), key);
  try {
    return read(object[key]);
  } catch (thrown) {
    return within(thrown, key);
  }
};

// [LAW:single-enforcer] The one place an unknown form's own fields are made:
// the tag it carried, and the mark naming the tag it stands in for. The
// generated reader writes the shared fields and the tag's value beside it.
export const unknownOf = <const Tag extends string>(
  object: Readonly<Record<string, unknown>>,
  tag: Tag,
): UnknownOwn & { readonly [UNKNOWN]: Tag } => ({
  named: field(object, tag, string),
  [UNKNOWN]: tag,
});

// The fields of a record that grows that `declared` does not hold, by name.
export const unknownFields = (
  object: Readonly<Record<string, unknown>>,
  declared: ReadonlySet<string>,
): Grows => {
  const [first, ...more] = Object.keys(object).filter(
    (key) => !declared.has(key),
  );
  return first === undefined ? {} : { [UNKNOWN_FIELDS]: [first, ...more] };
};

// A field its type lets be absent: JSON leaves out a field held at
// `undefined`, so absent and `undefined` are one.
export const optional = <K extends string, T>(
  object: Readonly<Record<string, unknown>>,
  key: K,
  read: Read<T>,
): { readonly [P in K]?: T } =>
  object[key] === undefined
    ? {}
    : ({ [key]: field(object, key, read) } as { readonly [P in K]?: T });

// A field its type only lets be absent (`path?: undefined`).
export const absent = (
  object: Readonly<Record<string, unknown>>,
  key: string,
): { readonly [key: string]: never } =>
  object[key] === undefined
    ? {}
    : within(
        new WireUnread([], `expected no value, found ${found(object[key])}`),
        key,
      );

// Every key of a record `declared` does not hold, each read by `key` and its
// value by `read`. [LAW:types-are-the-program] Built from its entries, so
// every key is the record's own, `__proto__` included: assigning one into an
// object literal would set the record's prototype instead.
export const rest = <K extends string, T>(
  object: Readonly<Record<string, unknown>>,
  declared: ReadonlySet<string>,
  key: (raw: string) => K,
  read: Read<T>,
): Readonly<Record<K, T>> =>
  Object.fromEntries(
    Object.entries(object).flatMap(([raw, value], position) => {
      if (declared.has(raw)) return [];
      try {
        return [[key(raw), read(value)] as const];
      } catch (thrown) {
        return within(thrown, dataKey(raw, position));
      }
    }),
  ) as Readonly<Record<K, T>>;

export const list = <T>(value: unknown, read: Read<T>): T[] => {
  if (!Array.isArray(value))
    return unread(`expected a list, found ${found(value)}`);
  const all: unknown[] = value;
  return all.map((_, i) => item(all, i, read));
};

// A step of a tuple's read: its items, between `least` and `most` of them
// (`null`: no bound), each then read by `item` or `itemsFrom`.
export const items = (
  value: unknown,
  least: number,
  most: number | null,
): readonly unknown[] => {
  if (!Array.isArray(value))
    return unread(`expected a list, found ${found(value)}`);
  const all: unknown[] = value;
  if (all.length < least)
    return unread(`expected at least ${least} items, found ${all.length}`);
  if (most !== null && all.length > most)
    return unread(`expected at most ${most} items, found ${all.length}`);
  return all;
};

export const item = <T>(
  all: readonly unknown[],
  index: number,
  read: Read<T>,
): T => {
  try {
    return read(all[index]);
  } catch (thrown) {
    return within(thrown, index);
  }
};

// A tuple's items from `start` on, each by `read`.
export const itemsFrom = <T>(
  all: readonly unknown[],
  start: number,
  read: Read<T>,
): T[] => all.slice(start).map((_, i) => item(all, start + i, read));

// A tuple, typed as the items it was built from.
export const tupleOf = <const T extends unknown[]>(...all: T): T => all;

// The tag a union of objects is told apart by, read before the member is.
export const tag = (value: unknown, key: string): unknown =>
  isPlainObject(value) ? value[key] : undefined;

// A tag that names none of its union's forms, refused at the tag.
export const unknownTag = (value: unknown, key: string): never => {
  const at = objectOf(value)[key];
  return within(new WireUnread([], unknownAt(key, at)), key);
};

// The first item a union of tuples is told apart by, read before the member
// is.
export const head = (value: unknown): unknown => {
  if (!Array.isArray(value)) return undefined;
  const all: unknown[] = value;
  return all[0];
};

// A first item that names none of its union's tuples, refused at it.
export const unknownHead = (value: unknown): never => {
  const at = items(value, 1, null)[0];
  return within(new WireUnread([], unknownAt("first item", at)), 0);
};

const unknownAt = (what: string, at: unknown): string =>
  at === undefined
    ? "missing"
    : `unknown ${what} ${JSON.stringify(at).slice(0, 80)}`;

// A union no tag tells apart: the first member that reads it. Its failure
// names each member's reason.
export const firstOf =
  <const R extends ReadonlyArray<Read<unknown>>>(...members: R) =>
  (value: unknown): ReturnType<R[number]> => {
    const reasons: string[] = [];
    for (const member of members) {
      try {
        return member(value) as ReturnType<R[number]>;
      } catch (thrown) {
        if (!(thrown instanceof WireUnread)) throw thrown;
        reasons.push(thrown.message);
      }
    }
    return unread(`matched none of its forms (${reasons.join("; ")})`);
  };
