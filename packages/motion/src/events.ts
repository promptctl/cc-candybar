import { runAll, type Stop } from "./contract.js";

// [LAW:types-are-the-program] Only the world's input can take part in
// delivery. A public listener observes an already delivered occurrence.
export const connect = Symbol("motion input");
type Input<T> = (value: T) => Stop;

export interface Stream<T> {
  listen(receive: (event: T) => void): Stop;
  readonly [connect]: (receive: Input<T>) => Stop;
}

function register<T>(listeners: Set<T>, listener: T) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function events<T>(): Stream<T> & { emit(value: T): void } {
  const inputs = new Set<Input<T>>();
  const observers = new Set<(value: T) => void>();
  const pending: Stop[] = [];

  return {
    [connect]: (input) => register(inputs, input),
    listen: (observe) => register(observers, (value) => observe(value)),
    emit(value) {
      // [LAW:no-ambient-temporal-coupling] Apply each world's changes before
      // any report or observer can replace the target. A nested emit applies
      // now too, and appends its notifications behind this occurrence.
      const outer = !pending.length;
      const active = [...observers];
      for (const input of [...inputs]) pending.push(input(value));
      for (const receive of active) pending.push(() => receive(value));
      if (!outer) return;
      try {
        runAll(pending);
      } finally {
        pending.length = 0;
      }
    },
  };
}
