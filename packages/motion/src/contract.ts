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

// [LAW:types-are-the-program] Only a successfully initialized device can
// supply the renderer behind this public handle.
export const deviceBrand = Symbol("motion device");
export interface Device {
  readonly [deviceBrand]: true;
  readonly canvas: HTMLCanvasElement;
  dispose(): void;
}

export type Report = { readonly root: HTMLElement } & (
  | { kind: "fault"; revision: number | null; error: MotionError }
  | { kind: "skipped"; revision: number; reason: string; error?: MotionError }
);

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
export interface World<K> extends View<K> {
  /** Another camera over the same physical history, attached at the top left. */
  view(root: HTMLElement, scale?: number): Camera<K>;
  /** Local point in [0,1)² of the fitted control, impulse in N s. */
  impulse(key: K, point: Vec, impulse: Vec): void;
}
