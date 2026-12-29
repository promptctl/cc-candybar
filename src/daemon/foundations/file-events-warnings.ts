// The bar's warning while file events may have gone unheard, from the
// delivery state the host reports.

import type { Delivery } from "./stats-snapshot";

export const iso = (at: number): string => new Date(at).toISOString();

export const stopped = (since: number): string =>
  `file events stopped at ${iso(since)}; the OS has delivered none since, not even for a file the daemon wrote to test it`;

// [LAW:no-silent-failure] The bar's row for as long as the span is open,
// whatever state delivery is in: an edit made after the span's start may never
// have been heard, and only an event the watch reports closes it. With no span
// open nothing can have gone unheard, so a delivering watch draws none, and
// neither does an owner never started: the page's simulated machine watches
// nothing an edit could depend on, and a test's daemon in a jest worker proves
// the watches it reads by a delivered event.
export interface FileEventsWarning {
  readonly kind: "file-events";
  readonly state: Delivery["kind"];
  readonly message: string;
}

// What a user sees go stale is a change inside a folder: only a folder is
// an OS watch (`ridesStream`). A file is polled and refreshes through any
// stall, and the row says so, so a reader knows which part of the bar to
// doubt.
const WATCHED_FOLDER =
  "a change inside a watched folder (a plugin installed, a folder a watch_file names)";
const STILL_READ = "config files and files a watch_file names still refresh";

export function fileEventsWarnings(d: Delivery): FileEventsWarning[] {
  if (d.missedSince === null) return [];
  const since = iso(d.missedSince);
  const message = (): string => {
    switch (d.kind) {
      case "delivering":
        return `file event delivery unconfirmed since ${since}: the probe file written to verify delivery has not been observed, so ${WATCHED_FOLDER} may have been missed; ${STILL_READ}`;
      case "stalled":
        return `${stopped(d.missedSince)}, so ${WATCHED_FOLDER} will not be detected until delivery resumes; ${STILL_READ}`;
      case "unmeasured":
        return `since ${since}, the daemon cannot verify whether file events are being delivered: ${d.reason}`;
    }
  };
  return [{ kind: "file-events", state: d.kind, message: message() }];
}
