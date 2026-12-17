import { sha256Text } from "./sha256.js";

// [LAW:types-are-the-program] A value JSON writes as itself: primitives,
// arrays, and objects whose fields are plain, optional fields included. A Set,
// a Map, a Date, a function or a symbol anywhere inside is `never`, because
// `JSON.stringify` writes the first three as `{}` and drops the last two, so a
// digest of one would miss whatever it held; a bigint it refuses to write. So
// is a field typed `unknown` or `any`: it admits any of them.
export type Plain<T> = unknown extends T
  ? never
  : T extends string | number | boolean | null | undefined
    ? T
    : T extends
          | ReadonlySet<unknown>
          | ReadonlyMap<unknown, unknown>
          | Date
          | ((...args: never[]) => unknown)
          | symbol
          | bigint
      ? never
      : T extends ReadonlyArray<infer E>
        ? ReadonlyArray<Plain<E>>
        : { readonly [K in keyof T]: Plain<T[K]> };

// [LAW:single-enforcer] A record's own value at `key`. A record that crossed
// as JSON has a prototype, so a key a config names, like `constructor`, reads
// the prototype's member unless only own keys are read.
export function ownValue<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

// [LAW:types-are-the-program] A union written as a map of its arms: each arm
// of `M` carries its name in the field `T`.
export type Tagged<T extends string, M> = {
  [K in keyof M]: { readonly [P in T]: K } & M[K];
}[keyof M];

export type TagTable<T extends string, M, R> = {
  readonly [K in keyof M]: (arm: { readonly [P in T]: K } & M[K]) => R;
};

// [LAW:dataflow-not-control-flow] A per-arm table read at a tagged value's arm.
export function byTag<T extends string, M, K extends keyof M, R>(
  tag: T,
  table: TagTable<T, M, R>,
  value: { readonly [P in T]: K } & M[K],
): R {
  const arm: K = value[tag];
  return table[arm](value);
}

// [LAW:types-are-the-program] An object written as the projection of a `T`:
// every key of `T`, optional ones included, and no other. Used with
// `satisfies`, so a field added to `T` fails to compile until its projection
// names it.
export type Projection<T> = { readonly [K in keyof T]-?: unknown };

// The identity of a plain value: sha256 hex over its JSON with keys sorted at
// every level, so two values built in any field order digest alike. Written
// `T & Plain<T>` because a constraint `T extends Plain<T>` is circular
// (TS2313).
export function digestOf<T>(value: T & Plain<T>): string {
  return sha256Text(JSON.stringify(canonical(value)));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}
