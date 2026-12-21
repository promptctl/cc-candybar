import type { DisplayClock } from "../render/animation-scheduler.js";
import type { Control, ControlContent, Dispose } from "./inputs.js";
import type { BodyState, Load } from "./loads.js";
import type { Medium } from "./air.js";
import type { AirSample } from "./air-grid.js";
import type { Entry, Fit, Point, Slot } from "./geometry.js";

// [LAW:one-way-deps] A presentation receives sampled geometry in metres.
// It needs no solver handles or access to live constraints.
export type Fixture =
  | { kind: "rail"; axis: "x" | "y"; at: Point }
  | { kind: "pivot"; at: Point }
  | { kind: "link"; from: Point; to: Point };

export interface Pose extends BodyState {
  readonly support: Point;
  /** Accumulated signed impulse and sum of normal impulse magnitudes in N·s. */
  readonly normalImpulse: Point;
  readonly normalTotal: number;
  /** End of the last step with a nonzero normal impulse in view seconds. */
  readonly lastContact: number | undefined;
  /** Most recent force and torque exchanged with the air, in N and N·m. */
  readonly airLoad: Load | undefined;
  readonly presence: "visible" | "hidden" | "exiting";
}

export interface Sample {
  readonly seconds: number;
  readonly suspendedSeconds: number;
  readonly awake: boolean;
  air(medium: Medium): AirSample | undefined;
  pose(control: Control): Pose | undefined;
}

export interface Drawing {
  readonly slot: Slot;
  readonly pose: Pose;
  readonly aperture: number;
  readonly content: ControlContent;
}

export interface Picture {
  readonly fields: ReadonlyMap<Medium, AirSample>;
  readonly fixtures: readonly Fixture[];
  readonly fit: Fit;
  readonly drawings: ReadonlyMap<Control, Drawing>;
}

export interface Hand {
  move(point: Point): void;
  release(): void;
}

export interface Interaction {
  invalidate(): void;
  grab(control: Control, local: Point, point: Point): Hand | undefined;
}

export interface Presenter {
  fit(entries: readonly Entry[], seconds: number): Fit;
  present(picture: Picture): void;
  cancel(): void;
  dispose: Dispose;
}

export interface LayoutHost {
  readonly clock: DisplayClock;
  connect(interaction: Interaction): Presenter;
}
