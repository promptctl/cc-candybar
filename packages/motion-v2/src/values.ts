import { source, type Storage } from "./access.js";
import type { Operation, Subject } from "./description.js";

export type Scalar =
  | string
  | number
  | bigint
  | boolean
  | symbol
  | null
  | undefined;
export function isScalar(value: unknown): value is Scalar {
  return (
    value === null || (typeof value !== "function" && typeof value !== "object")
  );
}

export type Description<T> = Subject<symbol, { initial: T }>;
export type Capture<T> = [T] extends [Scalar] ? [] : [capture: Operation<T, T>];

export interface Exact<T> {
  readonly exact: Operation<T, T>;
}
export type Retention<T> = [T] extends [Scalar]
  ? []
  : [capture: Operation<T, T> | Exact<T>];

export function scalar<T>(value: T) {
  if (!isScalar(value)) throw TypeError("structured data requires capture");
  return value;
}
export function captureFor<T>(
  policy?: Operation<T, T> | Exact<T>,
): Operation<T, T> {
  return !policy
    ? scalar
    : typeof policy === "function"
      ? policy
      : policy.exact.bind(policy);
}
// [LAW:locality-or-seam] The value owner controls copying. Its operation
// receives just the input, with no access to another admission's storage.
export function hold<T>(
  initial: T,
  policy?: Operation<T, T> | Exact<T>,
): Storage<T> {
  const capture = captureFor(policy);
  function snapshot(input: T) {
    const owned = capture(input);
    return () => capture(owned);
  }
  let current = snapshot(initial);
  return {
    ...source(() => current),
    retain: () => current,
    copy:
      typeof policy === "function"
        ? undefined
        : (sample) => capture(sample as T),
    prepare(next: T) {
      const read = snapshot(next);
      return {
        read,
        publish() {
          current = read;
        },
      };
    },
  };
}

export interface Batch<T> {
  readonly length: number;
  readonly at: (index: number) => T | undefined;
}

// A saved accessor must neither follow a reused slot nor retain the buffer.
export function borrow<T extends Scalar, R>(
  rows: ArrayLike<T>,
  use: (batch: Batch<T>) => R,
): R {
  const length = rows.length;
  let live: ArrayLike<T> | undefined = rows;
  function view() {
    if (!live) throw Error("expired batch");
    return live;
  }
  try {
    return use({
      get length() {
        view();
        return length;
      },
      at(index) {
        const data = view();
        if (Number.isInteger(index) && index >= 0 && index < length)
          return data[index];
        return undefined;
      },
    });
  } finally {
    live = undefined;
  }
}
