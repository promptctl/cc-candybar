import type { Camera, Milestone, MotionError, Stop, View } from "./contract.js";
import type { Stream } from "./events.js";
import type { Editor } from "./edit.js";
import type { Setup, Population } from "./rules.js";
import type {
  ControlPoint,
  Impulse,
  DepositSampleInput,
  DepositOptions,
} from "./values.js";

// [LAW:types-are-the-program] Only a successfully initialized device can
// supply the renderer behind this public handle.
export const deviceBrand = Symbol("motion device");
export interface Device {
  readonly [deviceBrand]: true;
  readonly canvas: HTMLCanvasElement;
  dispose(): void;
}

export type Report = {
  readonly root: HTMLElement;
  readonly source?: object;
} & (
  | { kind: "fault"; revision: number | null; error: MotionError }
  | {
      kind: "skipped";
      revision: number | null;
      reason: string;
      error?: MotionError;
    }
);

export interface World<K> extends Setup<K>, View<K>, Editor<K> {
  /** Solved occurrences published once after all cameras have sampled. */
  readonly milestones: Stream<Milestone>;
  /** Another camera over the same physical history, attached at the top left. */
  view(root: HTMLElement, scale?: number): Camera<K>;
  /** Local point in [0,1)² of the fitted control, impulse in N s. */
  impulse(key: K, point: ControlPoint, impulse: Impulse): void;
  /** Stream one batch at the input date without retaining an undo boundary. */
  emit(
    into: Population,
    items: readonly DepositSampleInput[],
    options?: DepositOptions,
  ): void;
  /** Run synchronous changes in order at one instant of this world. */
  batch(commands: () => void): void;
  /** Run once at the live layout's next frame. With sampling deferred, draw
   * only when work invalidates the world or it already owes a sample.
   * Rejection, replacement and disposal cancel input. */
  beforeFrame(commands: () => void, sampling?: "always" | "if-needed"): Stop;
  /** Pause the solver and display until every suspension is released. */
  suspend(): Stop;
}
