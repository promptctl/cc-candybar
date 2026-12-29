import { observable, runInAction } from "mobx";

import { panelRows } from "../bar-window/panel-rows.js";
import type {
  PanelHandoff,
  PanelInput,
  PanelFrame,
} from "../bar-window/panel-protocol.js";
import {
  BUTTONS,
  MODIFIERS,
  PLAIN_CLICK,
  gestureName,
} from "../click/gesture.js";
import type { Lane } from "../config/lanes.js";
import type { PrintedRows } from "../render/printed-statusline.js";
import type { Timekeeper } from "../time.js";
import type { RendererName } from "./foundations/renderer-name.js";
import type { SessionId } from "./foundations/session-id.js";
import { ATTACH_BUDGET_MS } from "./foundations/request-deadline.js";
import type { JuicedFrame } from "./frame-feed.js";

type Press = Extract<PanelInput, { kind: "attachedPress" }>["press"];

// [LAW:effects-at-boundaries] Send paint and placement. Signed links stay
// beside the real feed in the host and are looked up on that same revision.
function drawing({ cells, fit }: JuicedFrame, revision: number): PanelFrame {
  return {
    kind: "frame",
    revision,
    rows: panelRows(cells).map((row, y) => ({
      ...row,
      runs: row.runs.map((run, x) => {
        const part = fit.parts[y]?.[x];
        if (!part) return run;
        return part.kind === "body"
          ? { ...run, body: part.key }
          : { ...run, left: part.left, right: part.right };
      }),
    })),
  };
}

type Source =
  | { direction: "web"; terminal: JuicedFrame }
  | { direction: "hold" | "juiced"; terminal?: JuicedFrame };

type Switch = Source & {
  readonly owner: RendererName;
  readonly seed: number;
  cancelTimer: () => void;
  revision?: number;
  presented?: { revision: number; terminal: JuicedFrame };
};

interface Ports {
  clock: Pick<Timekeeper, "after">;
  seed(): number;
  visible(session: SessionId): boolean;
  printed(session: SessionId): PrintedRows | null;
  terminal(session: SessionId): JuicedFrame | undefined;
  send(session: SessionId, owner: RendererName, command: PanelHandoff): void;
  released(session: SessionId, owner: RendererName, reason: string): void;
}

// [LAW:single-enforcer] The route owns the session. A switch keeps only
// the panel, and only for the life of the two presentations it joins.
export class PanelHandoffs {
  // [LAW:no-ambient-temporal-coupling] Observable, so the display follows a
  // switch's owner as it opens and ends.
  private readonly active = observable.map<SessionId, Switch>(
    {},
    { deep: false },
  );
  private revision = 0;
  // Only a switch leaving WebKit already has a panel.
  private bound: SessionId | null = null;
  constructor(private readonly ports: Ports) {}

  sessions() {
    return this.active.keys();
  }
  owner(session: SessionId) {
    return this.active.get(session)?.owner;
  }
  using(name: RendererName) {
    return Array.from(this.active.values()).some(
      (value) => value.owner === name,
    );
  }

  private open(session: SessionId, owner: RendererName, source: Source) {
    const seed = this.ports.seed();
    // The attached controller may retry after five seconds on its next poll.
    // A lost destination can abandon a hold, never authorize a late start.
    const cancelTimer = this.ports.clock.after(
      "release pending statusline " + session,
      source.direction === "hold" ? ATTACH_BUDGET_MS : 15000,
      () => this.end(session, "destination did not arrive", seed),
      { unref: true },
    );
    const value: Switch = { owner, seed, cancelTimer, ...source };
    runInAction(() => this.active.set(session, value));
    return value;
  }

  // A session the display leaves ends its switch.
  bind(session: SessionId | null) {
    this.bound = session;
    for (const other of [...this.sessions()])
      if (other !== session) this.end(other, "superseded");
  }

  // A resumed Claude replaces its pane before committing the setting.
  resume(session: SessionId, owner: RendererName) {
    if (!this.ports.visible(session)) return;
    this.end(session, "superseded");
    const value = this.open(session, owner, { direction: "hold" });
    this.ports.send(session, owner, { direction: "hold", seed: value.seed });
  }

  selected(
    session: SessionId,
    owner: RendererName,
    previous: Lane | null | undefined,
    next: Lane | null,
  ) {
    const held = this.active.get(session);
    if (held && held.direction !== "hold") {
      if (next === (held.direction === "web" ? "window" : "statusline")) return;
      return this.end(session, "superseded");
    }
    if (previous === next || !previous) return;
    if (previous === "window" && next === "statusline") {
      if (session !== this.bound) return;
      if (held?.direction === "hold") {
        held.cancelTimer();
        runInAction(() => this.active.delete(session));
      } else if (!this.ports.visible(session)) return;
      const value = this.open(session, owner, { direction: "juiced" });
      this.ports.send(session, owner, { direction: "hold", seed: value.seed });
      this.arrive(session);
    } else if (previous === "statusline" && next === "window") {
      // The route releases the terminal feed before WebKit can measure its
      // first inset. Keep the confirmed drawing across that gap.
      const terminal = this.ports.terminal(session);
      if (terminal?.fit.transitions)
        this.open(session, owner, { direction: "web", terminal });
    } else this.end(session, "selection changed");
  }

  // Called before the new panel is ordered in, and when a terminal write
  // or the shared screen observation changes. Those arrive in either order.
  arrive(
    session: SessionId,
    change:
      | { height: number | undefined }
      | "terminal"
      | "visibility" = "visibility",
  ) {
    const active = this.active.get(session);
    if (!active || active.direction === "hold") return;
    if (active.direction === "web") {
      if (typeof change !== "object" || active.revision !== undefined) return;
      if (change.height !== active.terminal.cells.rows.length)
        return this.end(session, "terminal height changed");
    }
    const terminal =
      active.direction === "web"
        ? active.terminal
        : this.ports.terminal(session);
    if (!terminal) {
      if (change === "terminal" || active.revision !== undefined)
        this.end(session, "terminal unavailable");
      return;
    }
    if (!terminal.fit.transitions) return this.end(session, "motion disabled");
    if (active.direction === "juiced") {
      const visible = this.ports.printed(session);
      if (
        !this.ports.visible(session) ||
        visible?.rows !== terminal.cells.rows.length
      )
        return;
      // At most one drawing may be crossing WebKit's control pipe.
      // A slow child will take the latest reading as it finishes this one.
      if (
        active.terminal === terminal ||
        active.revision !== active.presented?.revision
      )
        return;
    }
    active.terminal = terminal;
    active.revision = ++this.revision;
    this.ports.send(session, active.owner, {
      direction: active.direction,
      seed: active.seed,
      frame: drawing(terminal, active.revision),
    });
  }

  presented(session: SessionId, revision: number) {
    const active = this.active.get(session);
    if (
      active?.direction !== "juiced" ||
      !active.terminal ||
      active.revision !== revision
    )
      return;
    active.presented = { revision, terminal: active.terminal };
    this.arrive(session);
  }

  href(session: SessionId, press: Press) {
    const shown = this.active.get(session)?.presented;
    if (shown?.revision !== press.revision) return;
    const run = shown.terminal.cells.rows[press.at.row]?.runs[press.at.run];
    const button = BUTTONS[press.button];
    if (!run || !button) return;
    const gesture = gestureName({
      button,
      modifiers: new Set(MODIFIERS.filter((key) => press[key])),
    });
    const href =
      run.region?.gestures[gesture] ??
      (gesture === PLAIN_CLICK ? run.link : undefined);
    // A moving meter can change every reading without moving the control.
    // The link itself must still be live at the hit location.
    const latest =
      this.ports.terminal(session)?.cells.rows[press.at.row]?.runs[
        press.at.run
      ];
    const current =
      latest?.region?.gestures[gesture] ??
      (gesture === PLAIN_CLICK ? latest?.link : undefined);
    return current === href ? href : undefined;
  }

  // [LAW:single-enforcer] Only the owner's panel carries a switch, so only
  // its loss ends one: another renderer's panel for the session is one the
  // display already left.
  lost(session: SessionId, renderer: RendererName) {
    const current = this.active.get(session);
    if (
      current?.owner === renderer &&
      current.direction !== "hold" &&
      (current.direction === "juiced" || current.revision !== undefined)
    )
      this.end(session, "panel unavailable");
  }

  end(session: SessionId, reason: string, seed?: number) {
    const current = this.active.get(session);
    if (!current || (seed !== undefined && current.seed !== seed)) return;
    runInAction(() => this.active.delete(session));
    current.cancelTimer();
    if (reason !== "complete")
      this.ports.send(session, current.owner, {
        direction: "cancel",
        seed: current.seed,
      });
    this.ports.released(session, current.owner, reason);
  }

  close() {
    for (const session of this.sessions()) this.end(session, "closing");
  }
}
