export type Vec = readonly [number, number];
export type Stop = () => void;

export class MotionError extends Error {
  override readonly name = "MotionError";
}

export function failure(message: string, cause: unknown): MotionError {
  const detail =
    cause instanceof Error ? `${message}: ${cause.message}` : message;
  return new MotionError(detail, { cause });
}

/** Time is finite, monotonic and measured in milliseconds. As with the
 * browser, requestAnimationFrame schedules a later display turn. */
export interface Clock {
  readonly performance: { now(): number };
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(id: number): void;
}

export interface Reading<T> {
  get(): T;
  subscribe(refresh: () => void): Stop;
}

// [LAW:composability] A failing observer or disposer does not own the
// lifetimes of the other observers or resources.
export function runAll(work: Iterable<Stop>) {
  const errors: unknown[] = [];
  for (const run of work) {
    try {
      run();
    } catch (cause) {
      errors.push(cause);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1)
    throw new AggregateError(errors, "Motion callbacks failed");
}

export function signal<T>(initial: T): Reading<T> & { set(value: T): void } {
  const listeners = new Set<() => void>();
  let value = initial;
  return {
    get: () => value,
    subscribe(refresh) {
      const notify = () => {
        if (listeners.has(notify)) refresh();
      };
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      runAll([...listeners]);
    },
  };
}

export interface Action {
  readonly generation: number;
  activate(): void;
}
/** The zero-based row and column are relative to the entire fitted strip. */
export type ActionAt<K> = (
  key: K,
  row: number,
  column: number,
) => Action | null;

// [LAW:decomposition] Published poses are values in metres, seconds and radians.
// Neither the renderer nor a consumer receives a handle into Rapier's heap.
export interface Piece<K> {
  readonly key: K;
  readonly status: "fitted" | "clipped" | "retiring";
  readonly interval: Vec;
  readonly centre: Vec;
  readonly size: Vec;
  readonly angle: number;
  readonly velocity: Vec;
  readonly spin: number;
  readonly mass: number;
  readonly inertia: number;
}

export interface ContactEndpoint<K> {
  readonly key: K;
  /** Normalized cut bounds on the fitted sheet. */
  readonly interval: Vec;
  /** Signed work on this portion in joules, positive when it gains energy. */
  readonly work: number;
}

/** One solved impulse at a pair of material points. */
export interface Contact<K> {
  readonly a: ContactEndpoint<K>;
  readonly b: ContactEndpoint<K>;
  /** Midpoint of the two witnesses in world metres at the start of the solve. */
  readonly point: Vec;
  /** Start of the solve in simulation seconds. */
  readonly time: number;
  /** Length of the solved interval in seconds. */
  readonly duration: number;
  /** World unit normal from a to b. */
  readonly normal: Vec;
  /** Impulse on b along the normal in N·s. */
  readonly normalImpulse: number;
  /** Signed impulse on b along [-normal.y, normal.x] in N·s. */
  readonly tangentImpulse: number;
  /** Mean tangential point velocity of b relative to a in m/s. */
  readonly slip: number;
}

export interface MemberState<K> {
  readonly key: K;
  readonly status: "fitted" | "clipped";
}

export interface Frame<K> {
  /** Layout order includes first admissions that have never had geometry. */
  readonly members: ReadonlyArray<MemberState<K>>;
  readonly revision: number;
  readonly sample: number;
  readonly pieces: ReadonlyArray<Piece<K>>;
  /** Solved impulses since the previous sample, in simulation order. */
  readonly contacts: ReadonlyArray<Contact<K>>;
  readonly simulatedSeconds: number;
  readonly omittedSeconds: number;
  readonly simulationMs: number;
  readonly submissionMs: number;
  readonly copyMs: number;
}

export type Presentation<K> =
  | { state: "pending"; previous: Frame<K> | null }
  | { state: "disposed" }
  | { state: "current"; frame: Frame<K>; activity: "running" | "idle" }
  | { state: "stale"; previous: Frame<K> | null; error: MotionError }
  | { state: "failed"; revision: number | null; error: MotionError };

export interface View<K> {
  readonly presentation: Reading<Presentation<K>>;
  retry(): void;
  dispose(): void;
}
export interface Camera<K> extends View<K> {
  zoom(scale: number): void;
}
