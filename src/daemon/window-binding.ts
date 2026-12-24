// [LAW:single-enforcer] Which WebKit display shows the bar, and over which
// session: at most one at a time. Each renderer name has its own helper and
// window, so a bar moving between names is shown on the new one only once
// the old one says its window is clear, or has ended.

import { compareStructural } from "mobx";

import type { DisplayClient } from "../bar-window/panel-protocol.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { SessionId } from "./foundations/session-id.js";

// The one session the display is bound to, the renderer whose window shows
// it, and the clients that display watches to place it.
export interface BoundDisplay<R extends string = string> {
  readonly renderer: R;
  readonly session: SessionId;
  readonly clients: readonly DisplayClient[];
}

// What a renderer's display is told: the sessions it attaches, and the
// clients it watches.
export interface Display {
  panels(sessions: readonly string[]): void;
  observe(clients: readonly DisplayClient[]): void;
}

export class DisplayBinding<R extends string> {
  private target: BoundDisplay<R> | null = null;
  // What the display last told to show a target was told, and that display:
  // only a display that exists is ever shown.
  private shown: {
    readonly target: BoundDisplay<R>;
    readonly display: Display;
  } | null = null;
  // [LAW:no-ambient-temporal-coupling] Renderers told to show nothing whose
  // window has not said it is clear. No timer ends the wait: a wedged helper
  // is its supervisor's to restart, and its end clears its window.
  private readonly clearing = new Set<R>();

  constructor(
    private readonly log: DaemonLogger,
    private readonly display: (renderer: R) => Display | undefined,
  ) {}

  bind(target: BoundDisplay<R> | null): void {
    if (compareStructural(this.target, target)) return;
    this.target = target;
    this.settle();
  }

  // A renderer's window shows no session: its attachments are detached, or
  // its helper has ended.
  cleared(renderer: R): void {
    if (!this.clearing.delete(renderer)) return;
    this.log("info", `window binding renderer=${renderer} cleared`);
    this.settle();
  }

  private settle(): void {
    const { target, shown } = this;
    // One renderer's window moves between its sessions by itself: it detaches
    // the old attachment before it attaches the new one.
    if (shown !== null && shown.target.renderer !== target?.renderer) {
      this.shown = null;
      this.clearing.add(shown.target.renderer);
      shown.display.observe([]);
      shown.display.panels([]);
    }
    if (target === null) return;
    const waiting = [...this.clearing].filter((r) => r !== target.renderer);
    if (waiting.length > 0) {
      this.log(
        "info",
        `window binding sid=${JSON.stringify(target.session)} renderer=${target.renderer} waits for ${waiting.join(",")}`,
      );
      return;
    }
    if (compareStructural(this.shown?.target, target)) return;
    const display = this.display(target.renderer);
    if (display === undefined) {
      this.log(
        "info",
        `window binding sid=${JSON.stringify(target.session)} renderer=${target.renderer} has no window`,
      );
      return;
    }
    // [LAW:single-enforcer] The one place a renderer is shown takes it out of
    // the wait: it moves between its own sessions itself, so a clear it owed
    // before is waited on by no one.
    this.clearing.delete(target.renderer);
    this.shown = { target, display };
    display.observe(target.clients);
    display.panels([target.session]);
  }
}
