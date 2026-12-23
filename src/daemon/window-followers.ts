import { compareStructural, observable, reaction, runInAction } from "mobx";
import { printedRows, sampleOfRuns } from "../render/printed-statusline.js";
import {
  clientKey,
  readAvailability,
  type Availability,
  type Client,
} from "../bar-window/availability.js";
import {
  hiddenBecause,
  issueOf,
  placePanel,
  placeScreen,
  type LayoutResult,
  type Placement,
} from "../bar-window/layout.js";
import { WindowIssues } from "../bar-window/issues.js";
import { logIssueChanges } from "./issue-log.js";
import type {
  GeometryCommand,
  PanelGeometry,
  PanelPresence,
} from "../bar-window/panel-protocol.js";
import type { PrintedRows } from "../render/printed-statusline.js";
import {
  paneIn,
  paneKey,
  sighting,
  SERVER_REPLACED,
  type TmuxHint,
} from "../tmux-hint.js";
import {
  changeLogger,
  type DaemonLogger,
  type LogLevel,
} from "../utils/logger.js";
import type { SessionId } from "./foundations/session-id.js";
import { runsProcess, type PaneVisibility } from "./pane-visibility.js";
import type { BarSelection } from "./bar-selection.js";
import {
  siteKey,
  siteLabel,
  type HeldSite,
  type SiteHold,
} from "./print-sites.js";
import type { SiteTicket } from "./statusline-takes.js";

// A pane that went with its server is a refusal like any other reason a
// session has no pane, so the session's ⚠ names the real cause.
export const WINDOW_SERVER_REPLACED = `The window surface's tmux pane is gone: ${SERVER_REPLACED}.`;

export interface WindowDemand {
  readonly target: SiteHold;
}

// [LAW:single-enforcer] The host uses the same resolution for the servers
// to observe and the panels to place.
type Resolved =
  | { readonly kind: "follow"; readonly site: HeldSite }
  | { readonly kind: "refuse"; readonly reason: string };

// [LAW:types-are-the-program] What a follower reads its rows from, and what it
// last learned there: a tmux pane, whose process the host sees come and go,
// or Claude's own terminal, whose marks the window helper reads off its
// screen.
type Reading =
  | {
      readonly kind: "pane";
      readonly pane: TmuxHint;
      // A cached view can predate a split. Only the disappearance of a pane
      // we have actually seen closes it.
      source: "waiting" | "live" | "closed";
    }
  | {
      readonly kind: "terminal";
      readonly pid: number;
      readonly tty: string;
      // The rows its terminal's screen last showed marked, or null for none
      // whole.
      marks: PrintedRows | null;
    };

const siteOf = (reading: Reading): HeldSite =>
  reading.kind === "pane"
    ? { kind: "pane", pane: reading.pane }
    : { kind: "terminal", pid: reading.pid, tty: reading.tty };

// [LAW:one-source-of-truth] Who reads a site's rows, told to the window
// helper with each client it observes there.
const READS = { pane: "tmux", terminal: "screen" } as const;

interface Following {
  readonly reading: Reading;
  readonly observations: Map<string, Availability>;
  readonly issues: WindowIssues;
  readonly logPrinted: (entry: [LogLevel, string]) => void;
  preferred?: Client;
  clients?: readonly Client[];
  // Stops telling its panel the layout the selection gives it.
  stopShowing: () => void;
}

// A pane follower whose pane closed stands until its session takes it back.
const closed = (follower: Following): boolean =>
  follower.reading.kind === "pane" && follower.reading.source === "closed";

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
  // [LAW:no-ambient-temporal-coupling] The last ask to read each terminal
  // site's screen, and the latest ask a read there has served. An ask is
  // sent again to every new attachment, so one minted before a follower
  // existed, or sent to an attachment since replaced, is still served.
  private asks = 0;
  private readonly asked = new Map<string, number>();
  private readonly served = observable.map<string, number>();
  private readonly stopLogging: () => void;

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
      "place" | "forget" | "layoutFor"
    >,
  ) {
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
    follower.issues.setSurface("");
    follower.stopShowing();
    this.place(session, follower);
    this.askAgain(session, follower);
    // A new attachment hears its layout even when the layout hasn't moved.
    follower.stopShowing = this.showing(session);
  }

  // [LAW:no-ambient-temporal-coupling] A screen follower's attachment hears
  // the last ask made of its site, whenever it was made.
  private askAgain(session: SessionId, follower: Following): void {
    if (follower.reading.kind !== "terminal") return;
    const seq = this.asked.get(siteKey(siteOf(follower.reading)));
    if (seq !== undefined) this.configure(session, { kind: "readRows", seq });
  }

  // Asks every follower reading `site` off its screen for a read made after
  // now, and answers the ticket that read serves.
  readScreen(
    site: Extract<HeldSite, { kind: "terminal" }>,
    why: string,
  ): SiteTicket {
    const key = siteKey(site);
    const seq = ++this.asks;
    this.asked.set(key, seq);
    this.log("info", `window screen read seq=${seq} ${why}`);
    for (const [session, follower] of this.active)
      if (
        follower.reading.kind === "terminal" &&
        follower.reading.tty === site.tty
      )
        this.configure(session, { kind: "readRows", seq });
    return { kind: "terminal", site: key, seq };
  }

  // Whether a read of the terminal site keyed `site` has served ask `seq`.
  servedSince(site: string, seq: number): boolean {
    return (this.served.get(site) ?? 0) >= seq;
  }

  // [LAW:dataflow-not-control-flow] A panel is told each change in the layout
  // the selection gives it, whichever of its placement or the answer moved.
  private showing(session: SessionId): () => void {
    return reaction(
      () => this.selection.layoutFor(session),
      (layout) => this.configure(session, layout),
      { equals: compareStructural, fireImmediately: true },
    );
  }

  geometry(session: SessionId, event: PanelGeometry): void {
    const follower = this.active.get(session);
    if (event.kind === "contentHeight") {
      const hadContent = (this.height.get(session)?.rows ?? 0) > 0;
      runInAction(() => this.height.set(session, event));
      if (hadContent === event.rows > 0) return;
    }
    if (!follower || closed(follower)) return;
    if (event.kind === "panelPrinted") {
      const { reading } = follower;
      const { pid, tty, runs, served } = event.printed;
      // A report about another client than the one this follower reads is
      // an older attachment's, and says nothing about this site.
      if (
        reading.kind !== "terminal" ||
        reading.pid !== pid ||
        reading.tty !== tty
      )
        return;
      const key = siteKey(siteOf(reading));
      runInAction(() =>
        this.served.set(key, Math.max(this.served.get(key) ?? 0, served)),
      );
      const sample = sampleOfRuns(runs);
      reading.marks = printedRows(sample);
      this.notePrinted(session, follower, sample);
      return this.place(session, follower);
    }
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
    holdsKeys: boolean,
  ) {
    follower.issues.setLayout(issueOf(next.placement));
    const watching = new Set(next.clients.map(clientKey));
    for (const key of follower.observations.keys())
      if (!watching.has(key)) follower.observations.delete(key);
    const preferred = follower.preferred;
    follower.preferred =
      next.selected ??
      (preferred && watching.has(clientKey(preferred)) ? preferred : undefined);
    const seen =
      next.selected && follower.observations.get(clientKey(next.selected));
    // The panel watches its clients before a layout names one of them: the
    // selection's layout reaches it when the placement's action ends.
    if (!compareStructural(follower.clients, next.clients)) {
      follower.clients = next.clients;
      const statusline = READS[follower.reading.kind];
      this.configure(session, {
        kind: "clients",
        clients: next.clients.map((client) => ({ ...client, statusline })),
      });
    }
    this.selection.place(session, {
      site: siteOf(follower.reading),
      placement: next.placement,
      printed,
      holdsKeys,
      // [LAW:types-are-the-program] A terminal not measured yet and one whose
      // Accessibility cannot tell are one fact to the answer: nothing shows
      // the keyboard here.
      keyboard: seen?.state === "measured" ? seen.keyboard : "unknown",
    });
  }

  // [LAW:one-source-of-truth] A follower places from what its own reading
  // knows: a pane from its tmux server's reads, a terminal from its screen.
  private place(session: SessionId, follower: Following) {
    const { reading } = follower;
    if (reading.kind === "terminal")
      return this.placeOnScreen(session, follower, reading);
    this.placeInPane(session, follower, reading);
  }

  private placeOnScreen(
    session: SessionId,
    follower: Following,
    reading: Extract<Reading, { kind: "terminal" }>,
  ) {
    const client = { pid: reading.pid, tty: reading.tty };
    const seen = follower.observations.get(clientKey(client));
    const hasContent = (this.height.get(session)?.rows ?? 0) > 0;
    const printed = hasContent ? reading.marks : null;
    this.publish(
      session,
      follower,
      {
        clients: [client],
        selected: client,
        placement: placeScreen(seen, printed),
      },
      printed,
      // [LAW:types-are-the-program] A terminal's grid is measured only for a
      // tab that holds one split, so a measured tab's keys are Claude's.
      seen?.state === "measured",
    );
  }

  private placeInPane(
    session: SessionId,
    follower: Following,
    reading: Extract<Reading, { kind: "pane" }>,
  ) {
    const { pane } = reading;
    const seen = sighting(this.servers.view(pane.socket), pane);
    // [LAW:types-are-the-program] An ordinary hidden state, or a failure the
    // bar shows; either way the panel hears why. Neither reads any rows or an
    // active pane.
    const unplaced = (placement: Placement) =>
      this.publish(session, follower, { clients: [], placement }, null, false);
    const hide = (reason: string) => unplaced({ kind: "hidden", reason });
    const fail = (issue: string) => unplaced({ kind: "failed", issue });
    if (seen.kind === "replaced") return fail(WINDOW_SERVER_REPLACED);
    if (reading.source === "closed") return fail("Claude's tmux pane closed");
    // Strips keep their geometry through observer loss. A native panel
    // must never cover the screen using that stale placement.
    if (seen.kind === "unobserved")
      return hide("The host is not hearing Claude's tmux server");
    if (!runsProcess(seen.view, pane)) {
      if (reading.source === "waiting" && !seen.view.panes.has(pane.pane))
        return hide("Claude's tmux pane has not appeared yet");
      reading.source = "closed";
      this.present(session, undefined, "Claude's tmux pane closed");
      return fail("Claude's tmux pane closed");
    }
    reading.source = "live";
    const view = this.servers.panels(pane.socket);
    const place = this.servers.geometry(pane.socket)?.panes.get(pane.pane);
    if (view?.kind === "failed") return fail(view.reason);
    if (view?.kind !== "ok" || !place)
      return hide("Claude's tmux pane has not been read yet");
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

  // The rows a session's statusline shows marked at its site: a pane's as
  // its tmux server last read them, whoever follows it, or a terminal's as
  // the session's own screen follower last read them.
  printed(session: SessionId, site: SiteHold): PrintedRows | null {
    if (site.kind === "refused") return null;
    if (site.kind === "pane")
      return printedRows(this.measured(site.pane) ?? "");
    const reading = this.active.get(session)?.reading;
    return reading?.kind === "terminal" && reading.tty === site.tty
      ? reading.marks
      : null;
  }

  // [LAW:single-enforcer] The host's one observer of a tmux server says when
  // what a follower lays out from may have moved there. A follower installs
  // nothing on the server to hear it.
  // [LAW:nothing-unseen] Each change in the rows printed in a follower's pane
  // is logged where the host learns of it, whichever read or notice found it.
  // [LAW:no-ambient-temporal-coupling] One read places every follower on its
  // server in one action, so the answer changes once, from the whole read.
  tmuxMoved(socket: string) {
    runInAction(() => {
      for (const [session, follower] of this.active) {
        const { reading } = follower;
        if (reading.kind !== "pane" || reading.pane.socket !== socket) continue;
        this.notePrinted(session, follower, this.measured(reading.pane));
        this.place(session, follower);
      }
    });
  }

  private notePrinted(
    session: SessionId,
    follower: Following,
    footer: string | undefined,
  ): void {
    const printed = printedRows(footer ?? "");
    follower.logPrinted([
      "info",
      `window sid=${JSON.stringify(session)} ${siteLabel(siteOf(follower.reading))} printed ${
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
    const reading = follower?.reading;
    if (
      !follower ||
      reading?.kind !== "pane" ||
      reading.source !== "closed" ||
      paneKey(pane) !== paneKey(reading.pane)
    )
      return;
    const view = this.servers.view(pane.socket);
    if (!view || !runsProcess(view, pane)) return;
    reading.source = "live";
    this.present(session, "measuring", "Claude's pane runs again");
    this.place(session, follower);
  }

  private resolve(want: WindowDemand): Resolved {
    if (want.target.kind === "refused")
      return { kind: "refuse", reason: want.target.reason };
    if (!this.supported)
      return { kind: "refuse", reason: "The window surface requires macOS." };
    return { kind: "follow", site: want.target };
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
        const reading: Reading =
          next.site.kind === "pane"
            ? { kind: "pane", pane: next.site.pane, source: "waiting" }
            : {
                kind: "terminal",
                pid: next.site.pid,
                tty: next.site.tty,
                marks: null,
              };
        const follower: Following = {
          reading,
          observations: prior?.observations ?? new Map(),
          issues:
            prior?.issues ??
            new WindowIssues((reason) =>
              runInAction(() => this.said.set(session, reason)),
            ),
          logPrinted: changeLogger(this.log),
          clients: prior?.clients,
          // The layout follows the session, wherever its pane moves.
          stopShowing: prior?.stopShowing ?? this.showing(session),
        };
        this.active.set(session, follower);
        if (!this.presence.has(session))
          this.present(session, "measuring", "the window follows the session");
        if (reading.kind === "pane")
          this.notePrinted(session, follower, this.measured(reading.pane));
        this.place(session, follower);
        this.askAgain(session, follower);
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
    const follower = this.active.get(session);
    if (!follower) return;
    follower.stopShowing();
    this.active.delete(session);
    this.configure(session, hiddenBecause("The window surface is retired"));
    this.configure(session, { kind: "clients", clients: [] });
  }

  close(): void {
    this.stopLogging();
    this.declare(new Map());
  }
}
