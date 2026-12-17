// [LAW:locality-or-seam] The seam between `launch.ts` and `RuntimeStats`.
// `launch.ts` cannot import `RuntimeStats` directly — that would couple every
// caller's runtime (Node fallback, install path) to the daemon's stats object.
// Instead, the daemon constructs a stats object that implements this
// interface and hands it to `createLauncher()`. Every other owner hands it
// `UNMETERED`.

import type { LaunchCategory } from "./launcher";

export interface LaunchStatsHandle {
  onStart(category: LaunchCategory): void;
  onEnd(category: LaunchCategory, durationMs: number): void;
  // A launch the launcher refused: no child started, so neither of the above.
  onRefused(category: LaunchCategory): void;
  // A pipe that outlived its launch, held by a process the launcher cannot
  // end: opened when the launch settles, closed when the pipe does — on its
  // own, or cut at the bound. An output's `bytes` are read and dropped as they
  // arrive; an input is still being written, so it reads none.
  onDrainOpen(category: LaunchCategory): void;
  onDrainRead(category: LaunchCategory, bytes: number): void;
  onDrainClose(category: LaunchCategory, end: DrainEnd): void;
  // A launched child's pipe failed to read, during its launch or after.
  onPipeError(category: LaunchCategory): void;
}

export type DrainEnd = "closed" | "cut";

// An owner that keeps no stats: a launch it starts is counted nowhere.
export const UNMETERED: LaunchStatsHandle = {
  onStart: () => {},
  onEnd: () => {},
  onRefused: () => {},
  onDrainOpen: () => {},
  onDrainRead: () => {},
  onDrainClose: () => {},
  onPipeError: () => {},
};
