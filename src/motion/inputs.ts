export type Dispose = () => void;

export interface Source<T> {
  get(): T;
  subscribe(changed: () => void): Dispose;
}

export type Input<T> = T | Source<T>;

export function source<T>(input: Input<T>): Source<T> {
  if (
    typeof input === "object" &&
    input !== null &&
    "get" in input &&
    "subscribe" in input
  )
    return input as Source<T>;
  return { get: () => input as T, subscribe: () => () => {} };
}

// [LAW:no-shared-mutable-globals] Each input is a separate channel. Snapshot
// its subscribers so a late attachment cannot receive an earlier occurrence.
export function events<T>() {
  const receivers = new Set<(value: T) => void>();
  return {
    emit(event: T) {
      for (const receive of [...receivers]) receive(event);
    },
    subscribe(receive: (event: T) => void): Dispose {
      const listener = (event: T) => receive(event);
      receivers.add(listener);
      return () => {
        receivers.delete(listener);
      };
    },
  };
}
export type Events<T> = ReturnType<typeof events<T>>;

// [LAW:one-type-per-behavior] A state subscription ends with its owner.
// Only the owner gets the writer and the terminal operation.
export function state<T>(initial: T) {
  let current = initial;
  const listeners = new Set<() => void>();
  let ended = false;
  const read: Source<T> = {
    get: () => current,
    subscribe(callback) {
      const notify = () => callback();
      if (!ended) listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  function set(next: T) {
    if (ended || Object.is(next, current)) return;
    current = next;
    for (const notify of [...listeners]) notify();
  }
  function end(next: T) {
    try {
      set(next);
    } finally {
      ended = true;
      listeners.clear();
    }
  }
  return { read, set, end };
}

export function value<T>(initial: T): Source<T> & { set(next: T): void } {
  const { read, set } = state(initial);
  return { ...read, set };
}

// [LAW:types-are-the-program] Rebinding a command changes its identity even
// if the operation draws the same label. A redraw can reuse this binding.
export const action = (run: () => void) => Object.freeze({ run });
export type Action = ReturnType<typeof action>;
export interface ControlContent {
  readonly label: string;
  readonly className?: string;
  readonly action: Action;
}

export function control(content: Input<ControlContent>, { mass = 0.16 } = {}) {
  if (!Number.isFinite(mass) || mass <= 0)
    throw new RangeError("Expected a positive mass in kg");
  return Object.freeze({ content: source(content), mass });
}
export type Control = ReturnType<typeof control>;
