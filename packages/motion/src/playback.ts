import { PhysicalTime, unitsPerSecond } from "./time.js";

interface Simulation<S> {
  readonly idle: boolean;
  step(): void;
  capture(): S;
  dispose(): void;
}

export interface SavedPlayback<S> {
  readonly state: S;
  readonly dateMs: number;
  readonly lastStep: number;
  readonly paused: boolean;
}

// Keep one completed sample across all solvers and views. The host supplies
// the command time so advancing a frame and changing a grip use the same clock.
export class Playback<S, T extends Simulation<S>> {
  private date: PhysicalTime;
  private lastStep = 0;
  private readonly period: number;
  private stoppedAt?: number;
  private paused = false;

  constructor(
    private simulation: T,
    private readonly open: (state: S) => T,
    hz: number,
    now: number,
  ) {
    this.date = new PhysicalTime(now);
    this.period = unitsPerSecond / hz;
  }

  get current() {
    return this.simulation;
  }

  get status() {
    return this.paused
      ? "Paused"
      : this.simulation.idle
        ? "Resting"
        : "Running";
  }

  advance(now: number) {
    if (this.stoppedAt !== undefined) return;
    const current = this.date.at(now);
    this.lastStep = Math.max(this.lastStep, current - 8 * this.period);
    while (current - this.lastStep >= this.period && !this.simulation.idle) {
      this.simulation.step();
      this.lastStep += this.period;
    }
    if (this.simulation.idle) {
      // An input after sleep must not inherit whole ticks that elapsed asleep.
      this.lastStep +=
        Math.floor((current - this.lastStep) / this.period) * this.period;
      this.stoppedAt = now;
    }
  }

  pause(now: number) {
    this.advance(now);
    this.stoppedAt ??= now;
    this.paused = true;
  }

  resume(now: number) {
    if (this.stoppedAt !== undefined) {
      this.date = this.date.rebase(this.stoppedAt, now);
      this.stoppedAt = undefined;
    }
    this.paused = false;
  }

  capture(now: number): SavedPlayback<S> {
    this.advance(now);
    return {
      state: this.simulation.capture(),
      dateMs: this.date.position(this.stoppedAt ?? now),
      lastStep: this.lastStep,
      paused: this.paused,
    };
  }

  static restore<S, T extends Simulation<S>>(
    saved: SavedPlayback<S>,
    open: (state: S) => T,
    hz: number,
    now: number,
  ) {
    const next = new Playback(open(saved.state), open, hz, now);
    next.date = new PhysicalTime(now, saved.dateMs);
    next.lastStep = saved.lastStep;
    next.paused = saved.paused;
    if (saved.paused || next.current.idle) next.stoppedAt = now;
    return next;
  }

  // [LAW:effects-at-boundaries] A failed edit never reaches the running
  // simulation, including native mutations already made in the draft.
  edit(change: (draft: T) => void) {
    const draft = this.open(this.simulation.capture());
    try {
      change(draft);
    } catch (error) {
      draft.dispose();
      throw error;
    }
    this.simulation.dispose();
    this.simulation = draft;
  }
}
