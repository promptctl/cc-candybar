import { compareStructural, observable, reaction, runInAction } from "mobx";
import { printedRows } from "../render/printed-statusline.js";
import {
  clientKey,
  readAvailability,
  type Availability,
  type Client,
} from "../bar-window/availability.js";
import { hidden, placePanel, type LayoutResult } from "../bar-window/layout.js";
import { WindowIssues } from "../bar-window/issues.js";
import type {
  GeometryCommand,
  PanelGeometry,
  PanelPresence,
} from "../bar-window/panel-protocol.js";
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

// A pane that went with its server is a refusal like any other reason a
// session has no pane, so the session's ⚠ names the real cause.
export const WINDOW_SERVER_REPLACED = `The window surface's tmux pane is gone: ${SERVER_REPLACED}.`;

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
  sent?: LayoutResult;
  // A cached view can predate a split. Only the disappearance of a pane
  // we have actually seen closes it.
  source: "waiting" | "live" | "closed";
  takenRows: number | null;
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

  constructor(
    private readonly log: DaemonLogger,
    private readonly supported: boolean,
    // The host's one observer of each tmux server: why it cannot hear one,
    // and the panes it last read there.
    private readonly servers: Pick<
      PaneVisibility,
      "loss" | "view" | "geometry" | "panels" | "readEarly"
    >,
    private readonly configure: (
      session: SessionId,
      command: GeometryCommand,
    ) => void,
  ) {
    // [LAW:nothing-unseen] A session's window issue is logged as it changes.
    this.stopLogging = reaction(
      () => new Map([...this.desired.keys()].map((s) => [s, this.issue(s)])),
      (next, prior) => {
        for (const session of new Set([...prior.keys(), ...next.keys()])) {
          const reason = next.get(session) ?? "";
          if ((prior.get(session) ?? "") !== reason)
            log(
              reason ? "warn" : "info",
              `window sid=${JSON.stringify(session)} ${reason || "ready"}`,
            );
        }
      },
      { equals: compareStructural },
    );
  }

  // [LAW:one-source-of-truth] Each cause clears only its own diagnostic.
  // The bar shows the most relevant live issue.
  issue(session: SessionId): string {
    const want = this.desired.get(session);
    if (want === undefined) return "";
    if (want.kind === "refuse") return want.reason;
    const lost = this.servers.loss(want.pane.socket);
    // [LAW:single-enforcer] A bar shows what the person at it can act on; the
    // host's defect in reading the server is its log's alone.
    if (lost && lost.kind !== "defect")
      return `The host cannot observe this tmux server: ${lost.reason}`;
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
    follower.sent = undefined;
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

  private publish(session: SessionId, follower: Following, next: LayoutResult) {
    const before = follower.sent;
    follower.sent = next;
    follower.issues.setLayout(next.issue ?? "");
    const watching = new Set(next.clients.map(clientKey));
    for (const key of follower.observations.keys())
      if (!watching.has(key)) follower.observations.delete(key);
    const preferred = follower.preferred;
    follower.preferred =
      next.selected ??
      (preferred && watching.has(clientKey(preferred)) ? preferred : undefined);
    if (!compareStructural(before?.clients, next.clients))
      this.configure(session, { kind: "clients", clients: next.clients });
    if (!compareStructural(before?.layout, next.layout))
      this.configure(session, next.layout);
  }

  private place(session: SessionId, follower: Following) {
    const { pane } = follower;
    const seen = sighting(this.servers.view(pane.socket), pane);
    const hide = (issue?: string) =>
      this.publish(session, follower, { clients: [], layout: hidden, issue });
    if (seen.kind === "replaced") return hide(WINDOW_SERVER_REPLACED);
    if (follower.source === "closed") return hide("Claude's tmux pane closed");
    // Strips keep their geometry through observer loss. A native panel
    // must never cover the screen using that stale placement.
    if (seen.kind === "unobserved") return hide();
    if (!runsProcess(seen.view, pane)) {
      if (follower.source === "waiting" && !seen.view.panes.has(pane.pane))
        return hide();
      follower.source = "closed";
      this.present(session, undefined, "Claude's tmux pane closed");
      return hide("Claude's tmux pane closed");
    }
    follower.source = "live";
    const view = this.servers.panels(pane.socket);
    const place = this.servers.geometry(pane.socket)?.panes.get(pane.pane);
    if (view?.kind !== "ok" || !place)
      return hide(view?.kind === "failed" ? view.reason : undefined);
    const hasContent = (this.height.get(session)?.rows ?? 0) > 0;
    this.publish(
      session,
      follower,
      placePanel(
        view.value,
        place,
        hasContent ? printedRows(place.footer ?? "") : null,
        follower.preferred,
        follower.observations,
      ),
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

  // Claude's statusline in `pane` took an answer `rows` rows tall. An answer of
  // another height than the last moves the rows a panel there stands on, which
  // tmux reports up to a second later, so the pane's server is read early for it.
  // [LAW:dataflow-not-control-flow] exception: the early read is an effect, and
  // it runs once for a change of height, never for each answer. The rows a read
  // finds can go on differing from the answer's for as long as the pane hides
  // them, in copy mode or scrolled away, so a read for each answer would find
  // them no sooner than the subscription does.
  statuslineTaken(pane: TmuxHint, rows: number): void {
    const key = paneKey(pane);
    for (const [session, follower] of this.active) {
      if (
        follower.source === "closed" ||
        paneKey(follower.pane) !== key ||
        follower.takenRows === rows
      )
        continue;
      this.servers.readEarly(
        pane.socket,
        `sid=${JSON.stringify(session)} pane=${pane.pane} rows=${rows} was=${follower.takenRows ?? "-"}`,
      );
      follower.takenRows = rows;
    }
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
    follower.takenRows = null;
    this.present(session, "measuring", "Claude's pane runs again");
    this.place(session, follower);
  }

  // The tmux servers a followed session lays out on, which the host observes.
  sockets(): ReadonlySet<string> {
    return new Set(
      [...this.desired.values()].flatMap((want) =>
        want.kind === "follow" ? [want.pane.socket] : [],
      ),
    );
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
          takenRows: null,
          sent: prior?.sent,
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
    if (!this.active.delete(session)) return;
    this.configure(session, hidden);
    this.configure(session, { kind: "clients", clients: [] });
  }

  close(): void {
    this.stopLogging();
    this.declare(new Map());
  }
}
