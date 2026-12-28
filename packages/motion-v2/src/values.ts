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
export type Description<T> = Subject<symbol, { initial: T }>;
export type Capture<T> = [T] extends [Scalar] ? [] : [capture: Operation<T, T>];

// [LAW:locality-or-seam] The value owner controls copying. Its operation
// receives just the input, with no access to another admission's storage.
export function hold<T>(
  initial: T,
  capture: Operation<T, T> = (value) => value,
): Storage<T> {
  function snapshot(input: T) {
    const owned = capture(input);
    return () => capture(owned);
  }
  let current = snapshot(initial);
  return {
    ...source(() => current),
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
