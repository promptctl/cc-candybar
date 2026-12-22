import { computed, reaction } from "mobx";
import type { Reading } from "./contract.js";

type Result<T> = { value: T } | { cause: unknown };

// [LAW:no-silent-failure] A selector error is itself a change. Observe the
// result so even a return to the last good value can recover the display.
export function observe<T>(read: () => T): Reading<T> {
  const current = computed<Result<T>>(
    () => {
      try {
        return { value: read() };
      } catch (cause) {
        return { cause };
      }
    },
    {
      equals: (a, b) =>
        "value" in a && "value" in b && Object.is(a.value, b.value),
    },
  );
  return {
    get() {
      const result = current.get();
      if ("cause" in result) throw result.cause;
      return result.value;
    },
    subscribe(changed) {
      return reaction(
        () => current.get(),
        () => changed(),
        {
          onError: (error) => {
            throw error;
          },
        },
      );
    },
  };
}
