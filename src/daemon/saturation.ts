// Whether this machine is too busy for the bar to be answered in time, judged
// from the renders the daemon answers.
//
// Only the daemon can see it: a request that reaches it after its client's
// deadline was delayed before the daemon did any work on it. A hang-up alone
// does not say so, since a slow daemon (a renderer warming up after a restart)
// makes clients hang up on requests it read in time. So the line is judged on
// late arrivals, and hang-ups are reported beside them.

import { recurrence } from "../utils/event-hold.js";

// How one render's request and answer fared against its client's wait.
export interface RenderTiming {
  readonly arrivedLate: boolean;
  readonly hungUp: boolean;
}

// What the last renders said when enough of them arrived late.
export interface Saturated {
  readonly renders: number;
  readonly late: number;
  readonly hungUp: number;
}

// [LAW:carrying-cost] The renders judged, across every session, since the
// machine is one, and how many of them must have arrived late: a lone late
// tick (a pause, a wake from sleep) raises nothing, and a stretch in which
// half the bar's requests come too late to be answered does.
export const SATURATION_WINDOW = 20;
export const SATURATION_LINE = 10;

export class Saturation {
  // A ring of the last renders: the next one heard replaces the oldest.
  private readonly last: RenderTiming[] = [];
  private next = 0;

  // `saturated` hears every render heard while the line is crossed: its
  // owner holds one warning and counts the rest.
  constructor(private readonly saturated: (reading: Saturated) => void) {}

  // [LAW:single-enforcer] Each render, once its reply's fate is known.
  heard(timing: RenderTiming): void {
    this.last[this.next] = timing;
    this.next = (this.next + 1) % SATURATION_WINDOW;
    const late = this.last.filter((t) => t.arrivedLate).length;
    if (late < SATURATION_LINE) return;
    this.saturated({
      renders: this.last.length,
      late,
      hungUp: this.last.filter((t) => t.hungUp).length,
    });
  }
}

// The warning, `more` times since it was last shown. It says what was
// observed, and what it means for the bar.
export const saturatedText = (
  { renders, late, hungUp }: Saturated,
  more: number,
): string =>
  `Too busy to answer the bar in time${recurrence(more)}: ${late} of the last ${renders} statusline requests reached the daemon after their client had stopped waiting, and ${hungUp} ${hungUp === 1 ? "answer went to a client that had" : "answers went to clients that had"} already hung up. This machine is too busy to run the daemon promptly, so until the load eases the bar shows pending values or its last frame, and clicks may be lost.`;
