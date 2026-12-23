import { compareStructural, observable, reaction, runInAction } from "mobx";
import { printedRows } from "../render/printed-statusline.js";
import {
  clientKey,
  readAvailability,
  type Availability,
  type Client,
} from "../bar-window/availability.js";
import {
  hiddenBecause,
  placePanel,
  type LayoutResult,
} from "../bar-window/layout.js";
import { WindowIssues } from "../bar-window/issues.js";
import { logIssueChanges } from "./issue-log.js";
import type {
  GeometryCommand,
  PanelGeometry,
  PanelLayout,
  PanelPresence,
} from "../bar-window/panel-protocol.js";
import type { PrintedRows } from "../render/printed-statusline.js";
import {
  paneIn,
  paneKey,
  sighting,
  SERVER_REPLACED,
  type SessionPane,
  type TmuxHint,
} from "../tmux-hint.js";
import {
  changeLogger,
  type DaemonLogger,
  type LogLevel,
} from "../utils/logger.js";
import type { SessionId } from "./foundations/session-id.js";
import { runsProcess, type PaneVisibility } from "./pane-visibility.js";
import {
  panelLayout,
  type BarSelection,
  type Placed,
} from "./bar-selection.js";

// A pane that went with its server is a refusal like any other reason a
// session has no pane, so the session's ⚠ names the real cause.
export const WINDOW_SERVER_REPLACED = `The window surface's tmux pane is gone: ${SERVER_REPLACED}.`;

const UNREAD = "Claude's tmux pane has not been read yet";

export interface WindowDemand {
  readonly target: SessionPane;
}

// [LAW:single-enforcer] The host uses the same resolution for the servers
// to observe and the panels to place.
type Resolved =
  | {
      readonly kind: "follow";
      readonly pane: TmuxHint;
    }
  | { readonly kind: "refuse"; readonly reason: string };

interface Following {
  readonly pane: TmuxHint;
  readonly observations: Map<string, Availability>;
  readonly issues: WindowIssues;
  readonly logPrinted: (entry: [LogLevel, string]) => void;
  preferred?: Client;
  // Its last placement, and what its panel was last told.
  placed: Placed;
  clients?: readonly Client[];
  layout?: PanelLayout;
  // A cached view can predate a split. Only the disappearance of a pane
  // we have actually seen closes it.
  source: "waiting" | "live" | "closed";
}

// [LAW:one-source-of-truth] Whether a panel's rows stay reserved, for every
// presence. They hold while it is hidden, which the host also hears of a
// panel covered or about to return: released there, Claude's footer shrinks
// under a panel that then lands on rows that moved. A panel that cannot
// present here needs no room.
const HOLDS_ROWS: Readonly<Record<"measuring" | PanelPresence, boolean>> = {
  measuring: true,
  ready: true,
  covered: true,
  hidden: true,
  unavailable: false,
};

export class WindowFollowers {
  private readonly desired = observable.map<SessionId, Resolved>(
    {},
    { deep: false },
  );
  private readonly inputIssues = observable.map<SessionId, string>();
  private readonly said = observable.map<SessionId, string>();
  private readonly active = new Map<SessionId, Following>();
  private readonly height = observable.map<
    SessionId,
    Extract<PanelGeometry, { kind: "contentHeight" }>
  >({}, { deep: false });
  // [LAW:types-are-the-program] Only an active follower can reserve rows.
  // Its first measurement precedes the native panel's first state.
  private readonly presence = observable.map<
    SessionId,
    "measuring" | PanelPresence
  >();
  private readonly stopLogging: () => void;
  private readonly stopShowing: () => void;

  constructor(
    private readonly log: DaemonLogger,
    private readonly supported: boolean,
    // The host's one observer of each tmux server: the panes it last read
    // there.
    private readonly servers: Pick<
      PaneVisibility,
      "view" | "geometry" | "panels"
    >,
    private readonly configure: (
      session: SessionId,
      command: GeometryCommand,
    ) => void,
    // [LAW:single-enforcer] The one answer to which panel shows, and where.
    private readonly selection: Pick<
      BarSelection,
      "place" | "forget" | "current"
    >,
  ) {
    this.stopShowing = reaction(
      () => this.selection.current(),
      () => {
        for (const [session, follower] of this.active)
          this.show(session, follower);
      },
    );
    this.stopLogging = logIssueChanges(
      log,
      "window",
      () => new Map([...this.desired.keys()].map((s) => [s, this.issue(s)])),
      "ready",
    );
  }

  // [LAW:one-source-of-truth] Each cause clears only its own diagnostic.
  // The bar shows the most relevant live issue of the window's own; why the
  // host cannot observe its server is the server's (PaneVisibility.issue).
  issue(session: SessionId): string {
    const want = this.desired.get(session);
    if (want === undefined) return "";
    if (want.kind === "refuse") return want.reason;
    return this.inputIssues.get(session) || this.said.get(session) || "";
  }

  clickIssue(session: SessionId, reason: string) {
    runInAction(() =>
      reason
        ? this.inputIssues.set(session, reason)
        : this.inputIssues.delete(session),
    );
  }

  visible(session: SessionId): boolean {
    return this.presence.get(session) === "ready";
  }

  // [LAW:one-source-of-truth] The rows a panel asks for are its content's,
  // from its first measurement on, before any placement.
  rows(session: SessionId): number {
    const state = this.presence.get(session);
    return state !== undefined && HOLDS_ROWS[state]
      ? (this.height.get(session)?.rows ?? 0)
      : 0;
  }

  reset(session: SessionId): void {
    runInAction(() => {
      this.clickIssue(session, "");
      this.height.delete(session);
      if (this.presence.has(session))
        this.present(session, "measuring", "a new attachment");
    });
    const follower = this.active.get(session);
    if (!follower) return;
    // [LAW:no-ambient-temporal-coupling] An attachment starts after demand
    // was declared. Its terminal observers need a fresh client list even
    // when the server hasn't moved since the previous attachment.
    follower.observations.clear();
    follower.preferred = undefined;
    follower.clients = undefined;
    follower.layout = undefined;
    follower.issues.setSurface("");
    this.place(session, follower);
  }

  geometry(session: SessionId, event: PanelGeometry): void {
    const follower = this.active.get(session);
    if (event.kind === "contentHeight") {
      const hadContent = (this.height.get(session)?.rows ?? 0) > 0;
      runInAction(() => this.height.set(session, event));
      if (hadContent === event.rows > 0) return;
    }
    if (!follower || follower.source === "closed") return;
    if (event.kind === "panelState") {
      this.present(session, event.state, event.reason || "the panel says so");
      follower.issues.setSurface(
        event.state === "unavailable" ? event.reason : "",
      );
      return;
    }
    if (event.kind === "panelAvailability") {
      const value = readAvailability(event.availability);
      follower.observations.set(clientKey(value), value);
    }
    this.place(session, follower);
  }

  private publish(
    session: SessionId,
    follower: Following,
    next: LayoutResult,
    printed: PrintedRows | null,
    paneActive: boolean,
  ) {
    follower.issues.setLayout(next.issue ?? "");
    const watching = new Set(next.clients.map(clientKey));
    for (const key of follower.observations.keys())
      if (!watching.has(key)) follower.observations.delete(key);
    const preferred = follower.preferred;
    follower.preferred =
      next.selected ??
      (preferred && watching.has(clientKey(preferred)) ? preferred : undefined);
    const seen =
      next.selected && follower.observations.get(clientKey(next.selected));
    const placed: Placed = {
      pane: follower.pane,
      result: next,
      printed,
      paneActive,
      keyboard: seen && "keyboard" in seen ? seen.keyboard : "unknown",
    };
    // The panel watches its clients before a layout names one of them.
    if (!compareStructural(follower.clients, next.clients)) {
      follower.clients = next.clients;
      this.configure(session, { kind: "clients", clients: next.clients });
    }
    follower.placed = placed;
    this.selection.place(session, placed);
    this.show(session, follower);
  }

  // [LAW:dataflow-not-control-flow] Every panel is told the layout the
  // selection gives it, whichever of its placement or the answer moved.
  private show(session: SessionId, follower: Following) {
    const layout = panelLayout(
      session,
      follower.placed,
      this.selection.current(),
    );
    if (compareStructural(follower.layout, layout)) return;
    follower.layout = layout;
    this.configure(session, layout);
  }

  private place(session: SessionId, follower: Following) {
    const { pane } = follower;
    const seen = sighting(this.servers.view(pane.socket), pane);
    // [LAW:types-are-the-program] An ordinary hidden state, or a failure the
    // bar shows; either way the panel hears why.
    // Neither reads any rows or an active pane.
    const hide = (reason: string) =>
      this.publish(
        session,
        follower,
        { clients: [], layout: hiddenBecause(reason) },
        null,
        false,
      );
    const fail = (issue: string) =>
      this.publish(
        session,
        follower,
        { clients: [], layout: hiddenBecause(issue), issue },
        null,
        false,
      );
    if (seen.kind === "replaced") return fail(WINDOW_SERVER_REPLACED);
    if (follower.source === "closed") return fail("Claude's tmux pane closed");
    // Strips keep their geometry through observer loss. A native panel
    // must never cover the screen using that stale placement.
    if (seen.kind === "unobserved")
      return hide("The host is not hearing Claude's tmux server");
    if (!runsProcess(seen.view, pane)) {
      if (follower.source === "waiting" && !seen.view.panes.has(pane.pane))
        return hide("Claude's tmux pane has not appeared yet");
      follower.source = "closed";
      this.present(session, undefined, "Claude's tmux pane closed");
      return fail("Claude's tmux pane closed");
    }
    follower.source = "live";
    const view = this.servers.panels(pane.socket);
    const place = this.servers.geometry(pane.socket)?.panes.get(pane.pane);
    if (view?.kind === "failed") return fail(view.reason);
    if (view?.kind !== "ok" || !place) return hide(UNREAD);
    const hasContent = (this.height.get(session)?.rows ?? 0) > 0;
    const printed = hasContent ? printedRows(place.footer ?? "") : null;
    this.publish(
      session,
      follower,
      placePanel(
        view.value,
        place,
        printed,
        follower.preferred,
        follower.observations,
      ),
      printed,
      place.active,
    );
  }

  private measured(pane: TmuxHint) {
    const view = this.servers.geometry(pane.socket);
    return view ? paneIn(view, pane)?.footer : undefined;
  }

  printed(pane: TmuxHint) {
    return printedRows(this.measured(pane) ?? "");
  }

  // [LAW:single-enforcer] The host's one observer of a tmux server says when
  // what a follower lays out from may have moved there. A follower installs
  // nothing on the server to hear it.
  // [LAW:nothing-unseen] Each change in the rows printed in a follower's pane
  // is logged where the host learns of it, whichever read or notice found it.
  tmuxMoved(socket: string) {
    for (const [session, follower] of this.active) {
      if (follower.pane.socket !== socket) continue;
      const footer = this.measured(follower.pane);
      this.notePrinted(session, follower, footer);
      this.place(session, follower);
    }
  }

  private notePrinted(
    session: SessionId,
    follower: Following,
    footer: string | undefined,
  ): void {
    const printed = printedRows(footer ?? "");
    follower.logPrinted([
      "info",
      `window sid=${JSON.stringify(session)} pane=${follower.pane.pane} printed ${
        printed
          ? `rows=${printed.rows} top=${printed.top} via=${printed.via}`
          : `none sample=${footer ?? "unread"}`
      }`,
    ]);
  }

  // Only the session itself can reclaim a closed pane after a process
  // returns. A new process in the same pane can belong to someone else.
  heardFrom(session: SessionId, pane: TmuxHint) {
    const follower = this.active.get(session);
    if (
      follower?.source !== "closed" ||
      paneKey(pane) !== paneKey(follower.pane)
    )
      return;
    const view = this.servers.view(pane.socket);
    if (!view || !runsProcess(view, pane)) return;
    follower.source = "live";
    this.present(session, "measuring", "Claude's pane runs again");
    this.place(session, follower);
  }

  private resolve(want: WindowDemand): Resolved {
    if (want.target.kind === "refused")
      return { kind: "refuse", reason: want.target.reason };
    if (!this.supported)
      return { kind: "refuse", reason: "The window surface requires macOS." };
    return {
      kind: "follow",
      pane: want.target.hint,
    };
  }

  declare(desired: ReadonlyMap<SessionId, WindowDemand>) {
    // [LAW:single-enforcer] A poll can restate every demand. Only changed
    // targets need placement. Retire a pane's old owner before its successor.
    runInAction(() => {
      for (const session of this.desired.keys())
        if (!desired.has(session)) {
          this.desired.delete(session);
          // Refusal alone keeps the attachment and its measured height.
          this.height.delete(session);
          this.retire(session);
          this.inputIssues.delete(session);
        }
      for (const [session, want] of desired) {
        const next = this.resolve(want);
        if (compareStructural(this.desired.get(session), next)) continue;
        this.desired.set(session, next);
        if (next.kind === "refuse") {
          this.retire(session);
          continue;
        }
        const prior = this.active.get(session);
        // One native attachment can move between panes. It won't repeat an
        // unchanged content height or terminal measurement on a move.
        const follower: Following = {
          pane: next.pane,
          observations: prior?.observations ?? new Map(),
          issues:
            prior?.issues ??
            new WindowIssues((reason) =>
              runInAction(() => this.said.set(session, reason)),
            ),
          logPrinted: changeLogger(this.log),
          source: "waiting",
          // What placing it says before its pane is read, until it is.
          placed: {
            pane: next.pane,
            result: { clients: [], layout: hiddenBecause(UNREAD) },
            printed: null,
            paneActive: false,
            keyboard: "unknown",
          },
          clients: prior?.clients,
          layout: prior?.layout,
        };
        this.active.set(session, follower);
        if (!this.presence.has(session))
          this.present(session, "measuring", "the window follows the session");
        this.notePrinted(session, follower, this.measured(next.pane));
        this.place(session, follower);
      }
    });
  }

  // [LAW:single-enforcer] Every change of a panel's presence, which decides
  // whether it shows, takes input and holds rows.
  // [LAW:nothing-unseen] Each one is logged, with the presence it replaced
  // and why.
  private present(
    session: SessionId,
    state: "measuring" | PanelPresence | undefined,
    why: string,
  ): void {
    const was = this.presence.get(session);
    if (was === state) return;
    this.log(
      "info",
      `window sid=${JSON.stringify(session)} presence=${state ?? "none"} was=${was ?? "none"} why=${JSON.stringify(why)}`,
    );
    runInAction(() =>
      state === undefined
        ? this.presence.delete(session)
        : this.presence.set(session, state),
    );
  }

  private retire(session: SessionId) {
    this.present(session, undefined, "the window is retired");
    this.said.delete(session);
    this.selection.forget(session);
    if (!this.active.delete(session)) return;
    this.configure(session, hiddenBecause("The window surface is retired"));
    this.configure(session, { kind: "clients", clients: [] });
  }

  close(): void {
    this.stopShowing();
    this.stopLogging();
    this.declare(new Map());
  }
}
