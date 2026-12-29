import { compareStructural, observable, reaction, runInAction } from "mobx";
import {
  printedRows,
  type MarkedRows,
  type PrintedRows,
} from "../render/printed-statusline.js";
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
  type ScreenMarks,
} from "../bar-window/layout.js";
import { WindowIssues } from "../bar-window/issues.js";
import { logIssueChanges } from "./issue-log.js";
import type {
  DisplayClient,
  DisplayObservation,
  GeometryCommand,
  PanelGeometry,
  PanelPresence,
} from "../bar-window/panel-protocol.js";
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
import type { WindowDemand, WindowDemands } from "./window-demand.js";
import {
  MAX_SITES,
  siteKey,
  siteLabel,
  terminalKey,
  type HeldSite,
  type SiteHold,
} from "./print-sites.js";
import type { Heard, StatuslineTakes } from "./statusline-takes.js";
import { ObservableLru } from "../utils/observable-lru.js";
import type { STATUSLINE_READS } from "../bar-window/window-schema.js";

// A pane that went with its server is a refusal like any other reason a
// session has no pane, so the session's ⚠ names the real cause.
export const WINDOW_SERVER_REPLACED = `The window surface's tmux pane is gone: ${SERVER_REPLACED}.`;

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
  | Extract<HeldSite, { kind: "terminal" }>;

const siteOf = (reading: Reading): HeldSite =>
  reading.kind === "pane" ? { kind: "pane", pane: reading.pane } : reading;

// [LAW:one-source-of-truth] Who reads a site's rows, told to the window
// helper with each client it observes there, in the wire's own values.
const READS: Readonly<
  Record<Reading["kind"], (typeof STATUSLINE_READS)[number]>
> = { pane: "tmux", terminal: "screen" };

// [LAW:one-source-of-truth] What the host knows of one terminal site's
// screen: the last ask to read it, the latest ask a read there has served,
// and what that read found. Kept by site, so every follower and take at the
// site reads one record, whichever attachment made the read.
interface Screen {
  readonly asked: number;
  readonly served: number;
  readonly marks: ScreenMarks;
}
const UNREAD: Screen = { asked: 0, served: 0, marks: { kind: "unread" } };

// [LAW:parse-dont-validate] A helper's report of one screen read: the row
// its bottommost mark is on, or why it read none, and what the log says of it.
const marksOf = ({
  run,
  failure,
}: {
  readonly run: MarkedRows | null;
  readonly failure: string | null;
}): {
  readonly read: Exclude<ScreenMarks, { kind: "unread" }>;
  readonly said: string;
} =>
  failure === null
    ? { read: { kind: "read", run }, said: marksSaid(run, "on screen") }
    : { read: { kind: "failed", reason: failure }, said: `failed ${failure}` };

interface Following {
  readonly reading: Reading;
  readonly issues: WindowIssues;
  readonly logPrinted: (entry: [LogLevel, string]) => void;
  preferred?: Client;
  // Stops telling its panel the layout the selection gives it.
  stopShowing: () => void;
}

// The clients the bound session's display watches.
export interface Watching {
  readonly session: SessionId;
  readonly clients: readonly DisplayClient[];
}

// The bound session and the site its demand follows.
interface Binding {
  readonly session: SessionId;
  readonly site: HeldSite;
}

const marksSaid = (run: MarkedRows | null, none: string): string =>
  run === null ? `none ${none}` : `bottom=${run.bottom} marked=${run.count}`;
const paneSaid = (run: MarkedRows | null): string => marksSaid(run, "in pane");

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
  private readonly inputIssues = observable.map<SessionId, string>();
  private readonly said = observable.map<SessionId, string>();
  // [LAW:types-are-the-program] At most one follower: the bound session's.
  private followed: {
    readonly session: SessionId;
    readonly follower: Following;
  } | null = null;
  // [LAW:one-source-of-truth] What the display sees of each client it
  // watches, by client: a switch between two sessions shown in one client
  // keeps the last measurement. The display reports only clients it watches,
  // and its record of a client ends when it stops watching it.
  private readonly observations = new Map<string, Availability>();
  private readonly watched = observable.box<Watching | null>(null, {
    deep: false,
  });
  // [LAW:one-source-of-truth] What the session's one attachment measured. It
  // ends only as an attachment begins or ends: the page reports a height only
  // when it changes, so one ended while its attachment lives is never
  // re-learned.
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
  // [LAW:no-ambient-temporal-coupling] An ask is sent again to every new
  // attachment, so one minted before a follower existed, or sent to an
  // attachment since replaced, is still served.
  private asks = 0;
  private readonly screens = new ObservableLru<string, Screen>(MAX_SITES);
  private readonly stopLogging: () => void;
  private readonly stopBinding: () => void;

  constructor(
    private readonly log: DaemonLogger,
    // [LAW:one-source-of-truth] Where each session prints, which this
    // follows and the selection reads.
    private readonly desired: WindowDemands,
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
      "place" | "forget" | "layoutFor" | "bound"
    >,
    // [LAW:one-source-of-truth] The answer last taken at each site: how many
    // rows Claude printed there.
    private readonly takes: Pick<StatuslineTakes, "taken">,
    private readonly followPane: (pane: TmuxHint | null) => void,
  ) {
    this.stopLogging = logIssueChanges(
      log,
      "window",
      () => new Map(this.desired.sessions().map((s) => [s, this.issue(s)])),
      "ready",
    );
    // [LAW:dataflow-not-control-flow] The follower follows the binding,
    // whichever of the candidate or its demand moved.
    this.stopBinding = reaction(
      (): Binding | null => {
        const session = this.selection.bound();
        const want = session === null ? undefined : this.desired.get(session);
        return session !== null && want?.kind === "follow"
          ? { session, site: want.site }
          : null;
      },
      (binding) => this.bind(binding),
      { equals: compareStructural },
    );
  }

  // The clients the bound session's display watches, or null for none.
  watching(): Watching | null {
    return this.watched.get();
  }

  private followerOf(session: SessionId): Following | undefined {
    return this.followed?.session === session
      ? this.followed.follower
      : undefined;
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
        this.present(session, "measuring", "its attachment began or ended");
    });
    const follower = this.followerOf(session);
    if (!follower) return;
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
    const { asked } = this.screen(follower.reading.tty);
    if (asked > 0) this.configure(session, { kind: "readRows", seq: asked });
  }

  private screen(tty: string): Screen {
    return this.screens.get(terminalKey(tty)) ?? UNREAD;
  }

  // The follower reading the terminal `tty` off its screen, if it is.
  private readerOf(tty: string) {
    const { reading } = this.followed?.follower ?? {};
    return reading?.kind === "terminal" && reading.tty === tty
      ? this.followed
      : null;
  }

  // Asks every follower reading `site` off its screen for a read made after
  // now, and answers whether a read has served the ask.
  readScreen(
    site: Extract<HeldSite, { kind: "terminal" }>,
    why: string,
  ): Heard {
    const seq = ++this.asks;
    this.screens.set(siteKey(site), { ...this.screen(site.tty), asked: seq });
    const reader = this.readerOf(site.tty);
    this.log(
      "info",
      `window screen read seq=${seq} reader=${reader === null ? "none" : JSON.stringify(reader.session)} ${why}`,
    );
    if (reader !== null)
      this.configure(reader.session, { kind: "readRows", seq });
    return () => this.screen(site.tty).served >= seq;
  }

  // [LAW:one-source-of-truth] A read of a terminal's screen is a fact about
  // the site its device names, whichever attachment made it, so it lands on
  // that site and places every follower reading it.
  private screenRead(
    printed: Extract<DisplayObservation, { kind: "displayPrinted" }>["printed"],
  ): void {
    const { tty, served } = printed;
    const was = this.screen(tty);
    // [LAW:one-source-of-truth] A record's marks are those of the read that
    // served its latest ask. A report from a read begun before that one
    // crossed it on the way here, and replaces nothing.
    if (served < was.served) return;
    const { read, said } = marksOf(printed);
    this.screens.set(terminalKey(tty), {
      asked: was.asked,
      served,
      marks: read,
    });
    const reader = this.readerOf(tty);
    if (reader === null) return;
    this.notePrinted(reader.session, reader.follower, said);
    this.place(reader.session, reader.follower);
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

  // What the display sees of a client it watches.
  observed(event: DisplayObservation): void {
    if (event.kind === "displayPrinted") return this.screenRead(event.printed);
    const value = readAvailability(event.availability);
    this.observations.set(clientKey(value), value);
    this.placeFollowed();
  }

  // [LAW:one-source-of-truth] A display that stops watching clients ends
  // what it saw of them: a display that watches them next reports afresh.
  unobserved(clients: readonly Client[]): void {
    for (const client of clients) this.observations.delete(clientKey(client));
    this.placeFollowed();
  }

  private placeFollowed(): void {
    if (this.followed !== null)
      this.place(this.followed.session, this.followed.follower);
  }

  geometry(session: SessionId, event: PanelGeometry): void {
    const follower = this.followerOf(session);
    if (event.kind === "contentHeight") {
      const hadContent = (this.height.get(session)?.rows ?? 0) > 0;
      runInAction(() => this.height.set(session, event));
      if (hadContent === event.rows > 0) return;
    }
    if (!follower || closed(follower)) return;
    if (event.kind === "panelState") {
      this.present(
        session,
        event.state,
        event.reason || "reported by the panel",
      );
      follower.issues.setSurface(
        event.state === "unavailable" ? event.reason : "",
      );
      return;
    }
    this.place(session, follower);
  }

  private publish(
    session: SessionId,
    follower: Following,
    next: LayoutResult,
    printed: PrintedRows | null,
  ) {
    follower.issues.setLayout(issueOf(next.placement));
    const watching = new Set(next.clients.map(clientKey));
    const preferred = follower.preferred;
    follower.preferred =
      next.selected ??
      (preferred && watching.has(clientKey(preferred)) ? preferred : undefined);
    // The display watches its clients before a layout names one of them:
    // the selection's layout reaches the panel when the placement's action
    // ends.
    const statusline = READS[follower.reading.kind];
    const clients = {
      session,
      clients: next.clients.map((client) => ({ ...client, statusline })),
    };
    if (!compareStructural(this.watched.get(), clients))
      runInAction(() => this.watched.set(clients));
    this.selection.place(session, {
      site: siteOf(follower.reading),
      placement: next.placement,
      printed,
    });
  }

  // [LAW:one-source-of-truth] A follower places from what its own reading
  // knows: the bottom a pane's tmux server or a terminal's screen reads, and as
  // many rows as the answer taken there printed.
  // [LAW:one-source-of-truth] Rows count only while the panel has content:
  // an empty panel takes none, whichever reader found them.
  private place(session: SessionId, follower: Following) {
    const { reading } = follower;
    const hasContent = (this.height.get(session)?.rows ?? 0) > 0;
    if (reading.kind === "terminal")
      return this.placeOnScreen(session, follower, reading, hasContent);
    this.placeInPane(session, follower, reading, hasContent);
  }

  // The rows the answer last taken at a site printed there, none before one.
  private printedAt(site: HeldSite): number {
    return this.takes.taken(site)?.printed.rows ?? 0;
  }

  private placeOnScreen(
    session: SessionId,
    follower: Following,
    reading: Extract<Reading, { kind: "terminal" }>,
    hasContent: boolean,
  ) {
    const client = { pid: reading.pid, tty: reading.tty };
    // A client whose terminal has not reported yet is still locating it.
    const seen: Availability = this.observations.get(clientKey(client)) ?? {
      ...client,
      kind: "availability",
      state: "locating",
    };
    const { marks } = this.screen(reading.tty);
    // An empty panel takes no rows, which is its own reason to hide, not a
    // fact about the screen.
    const rows = this.printedAt(reading);
    const placement: Placement = hasContent
      ? placeScreen(seen, marks, rows)
      : { kind: "hidden", reason: "The bar has drawn nothing to show yet" };
    this.publish(
      session,
      follower,
      { clients: [client], selected: client, placement },
      hasContent && marks.kind === "read" ? printedRows(marks.run, rows) : null,
    );
  }

  private placeInPane(
    session: SessionId,
    follower: Following,
    reading: Extract<Reading, { kind: "pane" }>,
    hasContent: boolean,
  ) {
    const { pane } = reading;
    const seen = sighting(this.servers.view(pane.socket), pane);
    // [LAW:types-are-the-program] An ordinary hidden state, or a failure the
    // bar shows; either way the panel hears why. Neither reads any rows or an
    // active pane.
    const unplaced = (placement: Placement) =>
      this.publish(session, follower, { clients: [], placement }, null);
    const hide = (reason: string) => unplaced({ kind: "hidden", reason });
    const fail = (issue: string) => unplaced({ kind: "failed", issue });
    if (seen.kind === "replaced") return fail(WINDOW_SERVER_REPLACED);
    if (reading.source === "closed") return fail("Claude's tmux pane closed");
    // Strips keep their geometry through observer loss. A native panel
    // must never cover the screen using that stale placement.
    if (seen.kind === "unobserved")
      return hide("The host is not receiving data from Claude's tmux server");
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
    const printed = hasContent
      ? printedRows(place.run, this.printedAt(siteOf(reading)))
      : null;
    this.publish(
      session,
      follower,
      placePanel(
        view.value,
        place,
        printed,
        follower.preferred,
        this.observations,
      ),
      printed,
    );
  }

  private measured(pane: TmuxHint) {
    const view = this.servers.geometry(pane.socket);
    return (view && paneIn(view, pane)?.run) ?? null;
  }

  // The rows shown at a site, whoever follows it: from the bottom a pane's tmux
  // server or a terminal's screen last read, as many as the answer taken
  // there printed.
  printed(site: SiteHold): PrintedRows | null {
    if (site.kind === "refused") return null;
    const rows = this.printedAt(site);
    if (site.kind === "pane")
      return printedRows(this.measured(site.pane), rows);
    const { marks } = this.screen(site.tty);
    return marks.kind === "read" ? printedRows(marks.run, rows) : null;
  }

  // [LAW:single-enforcer] The host's one observer of a tmux server says when
  // what a follower lays out from may have moved there. A follower installs
  // nothing on the server to hear it.
  // [LAW:nothing-unseen] Each change in the rows printed in a follower's pane
  // is logged where the host learns of it, whichever read or notice found it.
  // [LAW:no-ambient-temporal-coupling] One read places every follower on its
  // server in one action, so the answer changes once, from the whole read.
  tmuxMoved(socket: string) {
    const { followed } = this;
    const reading = followed?.follower.reading;
    if (
      followed === null ||
      reading?.kind !== "pane" ||
      reading.pane.socket !== socket
    )
      return;
    runInAction(() => {
      const { session, follower } = followed;
      this.notePrinted(
        session,
        follower,
        paneSaid(this.measured(reading.pane)),
      );
      this.place(session, follower);
    });
  }

  // Logs what a follower's reader last found, when it changes.
  private notePrinted(session: SessionId, follower: Following, said: string) {
    follower.logPrinted([
      "info",
      `window sid=${JSON.stringify(session)} ${siteLabel(siteOf(follower.reading))} printed ${said}`,
    ]);
  }

  // Only the session itself can reclaim a closed pane after a process
  // returns. A new process in the same pane can belong to someone else.
  heardFrom(session: SessionId, pane: TmuxHint) {
    const follower = this.followerOf(session);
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

  declare(desired: ReadonlyMap<SessionId, WindowDemand>) {
    // [LAW:single-enforcer] A poll can restate every demand; the binding
    // follows what changed.
    runInAction(() => {
      for (const [session, next] of this.desired.declare(desired))
        if (next === null) this.inputIssues.delete(session);
    });
  }

  // [LAW:single-enforcer] The one follower is the bound session's: a new
  // binding retires the old follower before the new one places, and a site
  // the bound session moves to is followed by the same panel.
  private bind(binding: Binding | null) {
    runInAction(() => {
      if (this.followed !== null && this.followed.session !== binding?.session)
        this.retire(
          binding === null
            ? "No conversation holds the display"
            : "The display moved to another session",
        );
      this.log(
        "info",
        binding === null
          ? "window bound none"
          : `window bound sid=${JSON.stringify(binding.session)} ${siteLabel(binding.site)}`,
      );
      this.followPane(binding?.site.kind === "pane" ? binding.site.pane : null);
      if (binding === null) return this.watched.set(null);
      const { session, site } = binding;
      const prior = this.followerOf(session);
      const reading: Reading =
        site.kind === "pane"
          ? { kind: "pane", pane: site.pane, source: "waiting" }
          : site;
      const follower: Following = {
        reading,
        issues:
          prior?.issues ??
          new WindowIssues((reason) =>
            runInAction(() => this.said.set(session, reason)),
          ),
        logPrinted: changeLogger(this.log),
        // The layout follows the session, wherever its pane moves.
        stopShowing: prior?.stopShowing ?? this.showing(session),
      };
      this.followed = { session, follower };
      if (!this.presence.has(session))
        this.present(session, "measuring", "the display is bound to it");
      if (reading.kind === "pane")
        this.notePrinted(
          session,
          follower,
          paneSaid(this.measured(reading.pane)),
        );
      this.place(session, follower);
      this.askAgain(session, follower);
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

  // Retires the one follower, telling its panel why it hides.
  private retire(why: string) {
    if (this.followed === null) return;
    const { session, follower } = this.followed;
    this.followed = null;
    this.present(session, undefined, "the window is retired");
    this.said.delete(session);
    this.selection.forget(session);
    follower.stopShowing();
    this.configure(session, hiddenBecause(why));
    this.watched.set(null);
  }

  close(): void {
    this.stopBinding();
    this.stopLogging();
    this.declare(new Map());
    this.bind(null);
  }
}
