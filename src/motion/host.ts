import type { DisplayClock } from "../render/animation-scheduler.js";
import type { Control, ControlContent, Dispose } from "./inputs.js";
import type { Entry, Fit, Point, Slot } from "./geometry.js";
import type { BodyState } from "./loads.js";

export interface Pose extends BodyState {
  readonly support: Point;
  readonly visible: boolean;
  readonly exiting: boolean;
}

export interface Sample {
  readonly seconds: number;
  readonly suspendedSeconds: number;
  readonly awake: boolean;
  pose(control: Control): Pose | undefined;
}

export interface Drawing {
  readonly slot: Slot;
  readonly pose: Pose;
  readonly aperture: number;
  readonly content: ControlContent;
}

export interface Picture {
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
