import { observable, runInAction, type ObservableMap } from "mobx";
import type { DaemonLogger } from "../utils/logger.js";
import type { SplitRows } from "../utils/statusline-extent.js";
import type { SessionId } from "./foundations/session-id.js";

// The surfaces that draw a session's bar in a strip split off below Claude's
// pane: the window's reserved pane, and the tmux bar pane.
export type StripLane = "window" | "pane";

// [LAW:one-source-of-truth] The rows each session's Claude pane and the strip
// drawing its bar divide between them, as each surface last read its own
// strip. A surface reports while it draws the session and ends its report
// when it stops. A read that fails reports nothing, because the strip stands
// in tmux until something moves it.
export class StripSplits {
  private readonly reports: Readonly<
    Record<StripLane, ObservableMap<SessionId, SplitRows>>
  > = {
    window: observable.map({}, { deep: false }),
    pane: observable.map({}, { deep: false }),
  };
  constructor(private readonly log: DaemonLogger) {}

  // What the lane's read of its strip found for the session: the rows the
  // strip and Claude's pane divide, or null while the lane holds none there.
  report(lane: StripLane, session: SessionId, rows: SplitRows | null): void {
    const held = this.reports[lane];
    if ((held.get(session) ?? null) === rows) return;
    runInAction(() =>
      rows === null ? held.delete(session) : held.set(session, rows),
    );
    // [LAW:nothing-unseen] The strip bounds the rows of every surface
    // showing the session's bar.
    this.log(
      "info",
      `strip lane=${lane} sid=${JSON.stringify(session)} splitRows=${rows ?? "-"}`,
    );
  }

  // The lane's standing reports.
  reported(lane: StripLane): ReadonlyMap<SessionId, SplitRows> {
    return this.reports[lane];
  }

  // [LAW:dataflow-not-control-flow] The split that bounds the session's bar.
  // One surface draws a session at a time, so one lane reports outside a
  // switch. Across one, the smaller split bounds the bar, so it never shows
  // more rows than either strip leaves room for.
  of(session: SessionId): SplitRows | undefined {
    return Object.values(this.reports)
      .flatMap((held) => held.get(session) ?? [])
      .sort((a, b) => a - b)[0];
  }
}
