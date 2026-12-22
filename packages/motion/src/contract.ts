export type Vec = readonly [number, number];
export type Stop = () => void;

export class MotionError extends Error {
  override readonly name = "MotionError";
}

export function failure(message: string, cause: unknown): MotionError {
  if (cause instanceof MotionError) return cause;
  return new MotionError(message, { cause });
}

export interface Device {
  readonly canvas: HTMLCanvasElement;
  dispose(): void;
}

export type Report =
  | { kind: "fault"; error: MotionError }
  | { kind: "skipped"; revision: number; reason: string };

export interface Clock {
  readonly performance: { now(): number };
  requestAnimationFrame(callback: () => void): number;
  cancelAnimationFrame(id: number): void;
}

export interface Reading<T> {
  get(): T;
  subscribe(refresh: () => void): Stop;
}

export function signal<T>(initial: T): Reading<T> & { set(value: T): void } {
  const listeners = new Set<() => void>();
  let value = initial;
  return {
    get: () => value,
    subscribe(refresh) {
      const notify = () => refresh();
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      for (const notify of [...listeners]) if (listeners.has(notify)) notify();
    },
  };
}

export interface Action {
  readonly generation: number;
  activate(): void;
}
export type ActionAt<K> = (
  key: K,
  row: number,
  column: number,
) => Action | null;

// [LAW:one-way-deps] Published poses are values in metres, seconds and radians.
// Neither the renderer nor a consumer receives a handle into Rapier's heap.
export interface Piece<K> {
  readonly key: K;
  readonly interval: Vec;
  readonly centre: Vec;
  readonly size: Vec;
  readonly angle: number;
  readonly velocity: Vec;
  readonly spin: number;
  readonly mass: number;
  readonly inertia: number;
}

export interface Frame<K> {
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
  | { state: "pending" | "disposed" }
  | { state: "current"; frame: Frame<K>; activity: "running" | "idle" }
  | { state: "stale"; previous: Frame<K> | null; error: MotionError }
  | { state: "failed"; error: MotionError };

export interface World<K> {
  readonly presentation: Reading<Presentation<K>>;
  /** Local point in [0,1)² of the fitted control, impulse in N s. */
  impulse(key: K, point: Vec, impulse: Vec): void;
  retry(): void;
  dispose(): void;
}
