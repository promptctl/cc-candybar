import type { Storage } from "./access.js";
import type { Operation, Subject } from "./description.js";

type Scalar = string | number | bigint | boolean | symbol | null | undefined;
export type Description<T> = Subject<symbol, { initial: T }>;
export type Capture<T> = [T] extends [Scalar] ? [] : [capture: Operation<T, T>];

// [LAW:locality-or-seam] The value owner controls copying. Its operation
// receives just the input, with no access to another admission's storage.
export function hold<T>(
  initial: T,
  capture: Operation<T, T> = (value) => value,
): Storage<T> {
  let value = capture(initial);
  return {
    read: () => capture(value),
    select() {
      const selected = value;
      return () => capture(selected);
    },
    prepare(next: T) {
      const captured = capture(next);
      return {
        read: () => capture(captured),
        publish() {
          value = captured;
        },
      };
    },
  };
}
