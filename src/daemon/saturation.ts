// Whether statusline requests are being read too late for the bar to be
// answered in time, judged from the requests the daemon reads.
//
// Only the daemon can see it: a request read after its client's deadline was
// delayed before the daemon did any work on it, by the machine's scheduling or
// the daemon's own loop, and the reading cannot tell those apart. A hang-up
// alone does not say so, since a slow render (a renderer warming up after a
// restart) makes clients hang up on requests read in time. So the threshold is
// judged on late requests, and hang-ups are reported beside them.

import { recurrence } from "../utils/event-hold.js";
import type { Lateness } from "./foundations/request-deadline.js";

// What the recent requests said when enough of them were read late.
export interface Saturated {
  readonly requests: number;
  readonly late: number;
  readonly hungUp: number;
}

// The requests judged, across every session, since the machine is one, and how
// many of them must have been read late: a lone late tick (a pause, a wake
// from sleep) raises nothing, and a stretch in which half the bar's requests
// come too late to be answered does. A request older than the span is about a
// stretch that has passed, so a bar idle since a busy minute is not judged on
// it.
export const SATURATION_WINDOW = 20;
export const SATURATION_THRESHOLD = 10;
export const SATURATION_SPAN_MS = 30_000;

interface Judged {
  // When it was heard, on the monotonic clock.
  readonly at: number;
  readonly late: boolean;
  readonly hungUp: boolean;
}

export class Saturation {
  // The recent requests, oldest first: within the span, and the last
  // `SATURATION_WINDOW` of them.
  private recent: readonly Judged[] = [];

  // `saturated` hears every late request heard while the threshold is
  // crossed: its owner holds one warning and counts the rest, so a recurrence
  // is one more late request, and a stretch of requests read in time ends it.
  constructor(private readonly saturated: (reading: Saturated) => void) {}

  // [LAW:single-enforcer] Each statusline request, once its reply's fate is
  // known, at the instant it arrived. One whose deadline was never read is no
  // sample of the machine's timing, so it takes no place in the window.
  heard(at: number, lateness: Lateness, hungUp: boolean): void {
    if (lateness === "unknown") return;
    this.recent = [
      ...this.recent.filter((r) => at - r.at < SATURATION_SPAN_MS),
      { at, late: lateness === "late", hungUp },
    ].slice(-SATURATION_WINDOW);
    const late = this.recent.filter((r) => r.late).length;
    if (lateness !== "late" || late < SATURATION_THRESHOLD) return;
    this.saturated({
      requests: this.recent.length,
      late,
      hungUp: this.recent.filter((r) => r.hungUp).length,
    });
  }
}

// The warning, `more` times since it was last shown. It says what was
// observed, and what it means for the bar.
export const saturatedText = (
  { requests, late, hungUp }: Saturated,
  more: number,
): string =>
  `Statusline requests were processed too late${recurrence(more)}: ${late} of the last ${requests} reached the daemon after the client had stopped waiting, and ${hungUp} ${hungUp === 1 ? "response was sent to a client that had" : "responses were sent to clients that had"} already disconnected. The requests were delayed before daemon processing began, either because the machine was too busy to schedule the daemon promptly or because of the daemon's own work. Until requests are processed within the deadline, the bar displays pending values or the last completed frame, and clicks may be lost.`;
