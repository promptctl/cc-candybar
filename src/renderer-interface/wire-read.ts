// The reads the generated wire parse is made of (./wire-parse.generated.ts):
// each takes a value as JSON delivered it and returns it as its type, or
// throws `WireUnread` saying what it found and where. Nothing here guesses or
// defaults: a value either is what its type says or the line is not read.
//
// [LAW:parse-dont-validate] Every read returns the typed value it checked,
// so no caller holds a value that was checked but kept as `unknown`.

import { isPlainObject } from "../config/loader/validate-core.js";
import { UNKNOWN_FIELDS, type Grows } from "./unknown.js";

// A key that is data rather than a field the type declares: a record's key,
// or a field the type does not have. Its position names it where the data
// is withheld.
interface DataKey {
  readonly key: string;
  readonly position: number;
}

type Step = string | number | DataKey;

// [LAW:no-silent-failure] Where in a line a read failed, from the line's
// root, and what it found there: the whole of what a refusal says.
export class WireUnread extends Error {
  constructor(
    readonly path: readonly Step[],
    readonly reason: string,
  ) {
    super(`${spelledPath(path, (step, i) => named(step.key, i))}: ${reason}`);
    this.name = "WireUnread";
  }

  // [LAW:effects-at-boundaries] Where the read failed in the type's own
  // words: its declared fields, list indices, and a data key by position.
  // A recording is shared to be replayed, and its keys and values can be
  // private, so a replay says this and leaves the reason to the line.
  get where(): string {
    return spelledPath(this.path, (step) => `[key ${step.position + 1}]`);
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
  path.length === 0
    ? "the line"
    : path
        .map((step, i) =>
          typeof step === "number"
            ? `[${step}]`
            : typeof step === "string"
              ? named(step, i)
              : dataKey(step, i),
        )
        .join("");

// What a value is, said the way a refusal names it.
const found = (value: unknown): string =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "a list"
      : typeof value === "object"
        ? "an object"
        : `${typeof value} ${JSON.stringify(value)}`.slice(0, 80);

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

// JSON carries no NaN and no Infinity, so a number it delivers is finite.
export const number: Read<number> = (value) =>
  typeof value === "number"
    ? value
    : unread(`expected a number, found ${found(value)}`);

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
  <const T extends ReadonlyArray<string | number>>(
    ...expected: T
  ): Read<T[number]> =>
  (value) =>
    (expected as readonly unknown[]).includes(value)
      ? (value as T[number])
      : unread(
          `expected one of ${expected.map((e) => JSON.stringify(e)).join(", ")}, found ${found(value)}`,
        );

// A JSON object's fields, refusing any it does not name: a field this build
// cannot honor would otherwise be dropped unsaid. An object whose type also
// takes any other key (`named` null) reads those keys through `rest`.
export const fields = (
  value: unknown,
  named: ReadonlySet<string> | null,
): Readonly<Record<string, unknown>> => {
  if (!isPlainObject(value))
    return unread(`expected an object, found ${found(value)}`);
  if (named !== null)
    for (const [position, key] of Object.keys(value).entries())
      if (!named.has(key))
        within(new WireUnread([], "no such field"), { key, position });
  return value;
};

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

// [LAW:single-enforcer] The one place an `Unknown` is made: an item whose
// tag names no form this build has, with the fields every form shares.
export const unknown = <T>(
  object: Readonly<Record<string, unknown>>,
  tag: string,
  shared: object,
): T =>
  ({ ...shared, [tag]: "unknown", named: field(object, tag, string) }) as T;

// The fields of a record that grows that `named` does not hold, by name.
export const unknownFields = (
  object: Readonly<Record<string, unknown>>,
  named: ReadonlySet<string>,
): Grows => {
  const [first, ...more] = Object.keys(object).filter((key) => !named.has(key));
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

// Every key of a record `named` does not hold, each read by `key` and its
// value by `read`.
export const rest = <K extends string, T>(
  object: Readonly<Record<string, unknown>>,
  named: ReadonlySet<string>,
  key: (raw: string) => K,
  read: Read<T>,
): Readonly<Record<K, T>> => {
  const out: Partial<Record<K, T>> = {};
  for (const [position, [raw, value]] of Object.entries(object).entries()) {
    if (named.has(raw)) continue;
    try {
      out[key(raw)] = read(value);
    } catch (thrown) {
      within(thrown, { key: raw, position });
    }
  }
  return out as Readonly<Record<K, T>>;
};

export const list = <T>(value: unknown, read: Read<T>): T[] => {
  if (!Array.isArray(value))
    return unread(`expected a list, found ${found(value)}`);
  const all: unknown[] = value;
  return all.map((_, i) => item(all, i, read));
};

// A tuple's items, between `least` and `most` of them (`null`: no bound).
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
  if (!isPlainObject(value))
    return unread(`expected an object, found ${found(value)}`);
  const at = value[key];
  return within(
    new WireUnread(
      [],
      at === undefined
        ? "missing"
        : `unknown ${key} ${JSON.stringify(at).slice(0, 80)}`,
    ),
    key,
  );
};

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
