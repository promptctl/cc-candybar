import { randomUUID } from "node:crypto";
import { createAtom, observable, runInAction } from "mobx";
import type { DeclaredLane } from "../config/lanes.js";
import { deliveredWithMouse } from "../bar-pane/pointer.js";
import type { TmuxHint } from "../tmux-hint.js";
import { paneKey, SERVER_REPLACED, sighting } from "../tmux-hint.js";
import type { Timekeeper } from "../time.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { SessionId } from "./foundations/session-id.js";
import type { WindowDemand } from "./window-demand.js";
import { WINDOW_SERVER_REPLACED } from "./window-followers.js";
import type { HeldSite, SiteHold } from "./print-sites.js";
import type { Subscriber } from "./frame-feed.js";
import type { BarPaneHost, BarPaneEdge, ManagedPane } from "./lane-setup.js";
import { heldStrip, type Strip } from "./strips.js";
import type {
  PaneHello,
  PanePlacement,
  PaneStream,
} from "./pane-subscription.js";
import {
  runsProcess,
  type PaneFacts,
  type ServerGeometry,
  type TmuxServerView,
} from "./pane-visibility.js";

// [LAW:types-are-the-program] Whether a session's renderer is the tmux pane,
// another one, or unknown while the source reports no session or the session
// has no view to say.
type PaneChoice = "pane" | "other" | "no-view";
type Lanes = Readonly<Record<SessionId, DeclaredLane>>;
const paneChoice = (lanes: Lanes, session: SessionId | null): PaneChoice => {
  const declared = session === null ? undefined : lanes[session];
  if (declared === undefined) return "no-view";
  return declared.lane === "pane" ? "pane" : "other";
};

interface Dependencies {
  panesOf(sid: SessionId): readonly TmuxHint[];
  // Where a session's statusline rows print, which its window follows.
  sitesOf(sid: SessionId): WindowDemand;
  // The session whose answer a terminal site last took: whose rows it shows.
  terminalOwner(
    site: Extract<HeldSite, { kind: "terminal" }>,
  ): SessionId | undefined;
  host: BarPaneHost;
  edge: BarPaneEdge;
  clock: Pick<Timekeeper, "detach" | "monotonic">;
  log: DaemonLogger;
  presenting?(): Iterable<SessionId>;
  windows(desired: ReadonlyMap<SessionId, WindowDemand>): void;
  subscribe(sid: SessionId, sub: Subscriber, replaces?: () => void): () => void;
  announce(): void;
  interest(source: TmuxHint): () => void;
  inPane<T>(source: TmuxHint, action: () => Promise<T>): Promise<T>;
  // Where a server last tiled its panes.
  geometry(socket: string): ServerGeometry | null;
}

interface Client {
  hello: PaneHello;
  stream: PaneStream;
  release: () => void;
  assignment: PanePlacement | null;
  leave: (() => void) | null;
  frame: string | null;
}
// The strip a client draws in: its drawing pane, split off the source.
const stripOf = (s: Physical, c: Client): Strip => ({
  source: s.source,
  pane: c.hello.drawing,
});
// Unknown discovery blocks opening. A missing pane can be opened once; a
// process that failed before hello stays failed until demand changes.
// A split command may fail after tmux committed it. A later confirmed report
// must rediscover the pane before retrying the split.
type OpenPermission = boolean | { retryAfter: number };
const SPLIT_RETRY_MS = 1000;

// What an assignment carries of its drawing pane: what the host's view last
// said of it, while it drew that assignment's session.
type Seen = Pick<PaneFacts, "shown" | "mouse" | "zoomed">;
const NOT_SEEN: Seen = { shown: false, mouse: false, zoomed: false };

// [LAW:one-source-of-truth] What is known of a pane drawing `session` when the
// host's view says nothing of it (an observation lost): the facts last seen
// while it drew that session, so its pointer claim stands. Facts seen for
// another session say nothing of this one.
const lastSeen = (placement: PanePlacement | null, session: SessionId): Seen =>
  placement?.session === session ? placement : NOT_SEEN;

type Slot =
  | { kind: "discover"; allowOpen: OpenPermission }
  | { kind: "missing"; allowOpen: OpenPermission }
  | {
      kind: "managed";
      pane: ManagedPane;
      seen: boolean;
      phase: "waiting" | "subscribed" | "retiring";
    };
interface Physical {
  source: TmuxHint;
  session: SessionId | null;
  clients: Set<Client>;
  busy: boolean;
  slot: Slot;
  lost: boolean;
  failure: string | null;
}
export class DeclaredSurfaces {
  private readonly sources = new Map<string, Physical>();
  private readonly views = new Map<string, TmuxServerView>();
  private lanes: Lanes = {};
  private closed = false;
  // [LAW:one-source-of-truth] Says when a client's assignment moves to
  // another session, so what is read off the assignments follows them.
  private readonly assignments = createAtom("bar pane assignments");
  // [LAW:one-source-of-truth] The tmux servers each session's surfaces need
  // observed: the server of the pane the session reported, for a session on
  // the pane or window lane or whose window still presents through a handoff.
  // The host observes every server named here, so what a bar says of one is
  // what the host heard of it.
  private readonly needed = observable.map<SessionId, readonly string[]>(
    {},
    { deep: false },
  );
  constructor(private readonly deps: Dependencies) {}

  // Observed, so what reads it follows the sessions and their servers.
  servers(): ReadonlyMap<SessionId, readonly string[]> {
    return this.needed;
  }

  // The strips a session stands in: the drawing panes assigned the session.
  strips(session: SessionId): Strip[] {
    this.assignments.reportObserved();
    return [...this.sources.values()].flatMap((s) =>
      [...s.clients].flatMap((c) =>
        c.assignment?.session === session ? [stripOf(s, c)] : [],
      ),
    );
  }

  // The host's view of a source's socket, when it is a view of the source's
  // own server.
  private current(source: TmuxHint): TmuxServerView | undefined {
    const seen = sighting(this.views.get(source.socket), source);
    return seen.kind === "current" ? seen.view : undefined;
  }
  private physical(source: TmuxHint): Physical {
    const key = paneKey(source);
    const held = this.sources.get(key);
    if (held) return held;
    const state: Physical = {
      source,
      session: null,
      clients: new Set(),
      busy: false,
      slot: { kind: "discover", allowOpen: true },
      lost: false,
      failure: null,
    };
    this.sources.set(key, state);
    return state;
  }

  confirmed(source: TmuxHint, session: SessionId | null): void {
    if (this.closed) return;
    const state = this.physical(source);
    if (session !== state.session && "allowOpen" in state.slot)
      state.slot.allowOpen = true;
    state.session = session;
    // The authority releases only on proven physical loss or a move. Unknown
    // observations arrive separately and keep the existing handoff alive.
    state.lost = session === null;
    this.reconcile(state);
    this.reported();
  }
  retryOnReport(
    source: TmuxHint,
    session: SessionId,
    verify: () => Promise<boolean>,
  ): void {
    const state = this.sources.get(paneKey(source));
    if (
      !state ||
      !this.current(source) ||
      state.session !== session ||
      paneChoice(this.lanes, session) !== "pane" ||
      state.busy ||
      !("allowOpen" in state.slot)
    )
      return;
    const retry = state.slot.allowOpen;
    if (
      typeof retry === "boolean" ||
      this.deps.clock.monotonic() < retry.retryAfter
    )
      return;
    // One in-flight proof consumes this report, including concurrent duplicates.
    retry.retryAfter = Infinity;
    this.deps.clock.detach(
      `verify split retry for ${source.pane}`,
      async () => {
        try {
          if (
            (await verify()) &&
            !this.closed &&
            this.sources.get(paneKey(source)) === state &&
            state.session === session &&
            paneChoice(this.lanes, session) === "pane" &&
            "allowOpen" in state.slot &&
            state.slot.allowOpen === retry
          ) {
            // A snapshot can start discovery while the source proof is pending.
            // Let that lookup finish against the updated permission.
            state.slot.allowOpen = true;
            if (state.slot.kind === "missing")
              state.slot = { kind: "discover", allowOpen: true };
            this.reconcile(state);
          }
        } finally {
          retry.retryAfter = this.deps.clock.monotonic() + SPLIT_RETRY_MS;
        }
      },
    );
  }

  declare(lanes: Lanes): void {
    const prior = this.lanes;
    this.lanes = lanes;
    for (const s of this.sources.values()) {
      if (
        paneChoice(prior, s.session) !== paneChoice(lanes, s.session) &&
        "allowOpen" in s.slot
      )
        s.slot.allowOpen = true;
      this.reconcile(s);
    }
    this.reported();
  }
  reported(): void {
    const windows = new Map<SessionId, WindowDemand>();
    const servers = new Map<SessionId, readonly string[]>();
    const sessions = new Set(this.deps.presenting?.());
    const observe = (sid: SessionId, socket: string) => {
      const sockets = servers.get(sid) ?? [];
      if (!sockets.includes(socket))
        servers.set(sid, [...sockets, socket].sort());
    };
    for (const [id, declared] of Object.entries(this.lanes)) {
      const sid = id as SessionId;
      if (declared.lane === "window") sessions.add(sid);
      if (declared.lane === "pane")
        for (const pane of this.deps.panesOf(sid)) observe(sid, pane.socket);
    }
    for (const sid of sessions) {
      const demand: WindowDemand = this.deps
        .sitesOf(sid)
        .flatMap(({ pid, target }) => {
          if (target.kind === "pane") {
            observe(sid, target.pane.socket);
            if (
              sighting(this.views.get(target.pane.socket), target.pane).kind ===
              "replaced"
            )
              target = { kind: "refused", reason: WINDOW_SERVER_REPLACED };
          }
          const owner = this.ownerOf(target);
          return !owner || owner === sid ? [{ pid, target }] : [];
        });
      if (demand.length) windows.set(sid, demand);
    }
    runInAction(() => this.needed.replace(servers));
    this.deps.windows(windows);
  }
  // [LAW:single-enforcer] The one session a site's window demand belongs to:
  // a pane's confirmed source, or the session a terminal's last take was for.
  // Every other session at the site follows nothing there.
  private ownerOf(target: SiteHold): SessionId | undefined {
    if (target.kind === "pane")
      return this.sources.get(paneKey(target.pane))?.session ?? undefined;
    if (target.kind === "terminal") return this.deps.terminalOwner(target);
    return undefined;
  }
  observed(socket: string, view: TmuxServerView | null): void {
    if (this.closed) return;
    if (view) this.views.set(socket, view);
    else this.views.delete(socket);
    for (const state of [...this.sources.values()]) {
      if (state.source.socket !== socket) continue;
      if (sighting(view, state.source).kind === "replaced") {
        this.end(state, SERVER_REPLACED);
        continue;
      }
      if (view && !runsProcess(view, state.source)) state.lost = true;
      const slot = state.slot;
      if (view && slot.kind === "managed") {
        if (view.panes.has(slot.pane.drawing)) slot.seen = true;
        else if (slot.seen) {
          this.refuseAll(state, "drawing pane closed");
          if (slot.phase === "waiting")
            this.failure(state, "drawing pane exited before it enrolled");
          state.slot = {
            kind: "discover",
            allowOpen: slot.phase !== "waiting",
          };
        }
      }
      this.reconcile(state);
    }
    // A window follows the pane its session reported, which a changed view can
    // make gone.
    this.reported();
  }
  // Where the server tiles its panes may have changed, which decides whether
  // a bar pane there is held.
  moved(socket: string): void {
    for (const state of [...this.sources.values()])
      if (state.source.socket === socket) this.reconcile(state);
  }

  enroll(hello: PaneHello, stream: PaneStream): () => void {
    if (this.closed) {
      stream.disconnect();
      return () => {};
    }
    const source = {
      socket: hello.socket,
      server: hello.serverPid,
      pane: hello.source,
      truecolor: null,
    };
    const seen = sighting(this.views.get(hello.socket), source);
    if (seen.kind === "replaced") {
      stream.refused(SERVER_REPLACED);
      return () => {};
    }
    const drawing =
      seen.kind === "current" ? seen.view.panes.get(hello.drawing) : undefined;
    if (drawing && drawing.process?.pid !== hello.followerPid) {
      stream.refused("tmux drawing pane does not run this follower");
      return () => {};
    }
    const s = this.physical(source);
    const client: Client = {
      hello,
      stream,
      release: () => {},
      assignment: null,
      leave: null,
      frame: null,
    };
    s.clients.add(client);
    client.release = this.deps.interest(source);
    for (const other of [...s.clients]) {
      if (
        other !== client &&
        other.hello.instance === hello.instance &&
        other.hello.drawing === hello.drawing &&
        other.hello.followerPid === hello.followerPid
      ) {
        this.remove(s, other);
        other.stream.refused("physical connection replaced");
      }
    }
    if (s.slot.kind === "missing")
      s.slot = { kind: "discover", allowOpen: s.slot.allowOpen };
    this.reconcile(s);
    return () => {
      if (!s.clients.has(client)) return;
      const wasActive = client.assignment !== null;
      this.remove(s, client);
      // The stream closing does not prove its process died. Discover again,
      // then await its reconnect or the server's drawing-pane disappearance.
      if (wasActive && s.slot.kind === "managed" && s.slot.phase !== "retiring")
        s.slot = { kind: "discover", allowOpen: true };
      this.reconcile(s);
    };
  }

  // [LAW:single-enforcer] The one writer of a client's assignment.
  private assign(c: Client, p: PanePlacement | null): void {
    const moved = c.assignment?.session !== p?.session;
    c.assignment = p;
    if (moved) this.assignments.reportChanged();
  }

  private remove(s: Physical, c: Client): void {
    s.clients.delete(c);
    this.assign(c, null);
    c.leave?.();
    c.leave = null;
    c.release();
  }
  private refuseAll(s: Physical, reason: string): void {
    for (const c of [...s.clients]) {
      this.remove(s, c);
      c.stream.refused(reason);
    }
  }
  private end(s: Physical, reason: string): void {
    this.sources.delete(paneKey(s.source));
    this.refuseAll(s, reason);
  }
  close(): void {
    this.closed = true;
    // Socket shutdown makes surviving followers reconnect to the next host.
    for (const s of this.sources.values())
      for (const c of [...s.clients]) {
        this.remove(s, c);
        c.stream.disconnect();
      }
    this.sources.clear();
    this.views.clear();
  }

  private attach(
    s: Physical,
    c: Client,
    sid: SessionId,
    { shown, mouse, zoomed }: Seen,
  ): void {
    const previous = c.assignment;
    const held = heldStrip(stripOf(s, c), this.deps.geometry(s.source.socket));
    const samePointer =
      previous?.session === sid &&
      previous.shown === shown &&
      previous.mouse === mouse;
    if (samePointer && previous.zoomed === zoomed && previous.held === held)
      return;
    const p: PanePlacement = {
      session: sid,
      shown,
      mouse,
      zoomed,
      held,
      owner: samePointer ? previous.owner : randomUUID(),
    };
    s.failure = null;
    this.assign(c, p);
    if (previous?.session !== sid) c.frame = null;
    c.stream.update(p, c.frame);
    if (samePointer) {
      this.deps.announce();
      return;
    }
    // [LAW:no-ambient-temporal-coupling] Every assignment carries its pointer
    // authority. A late report or delivery from even an earlier visit to the
    // same session cannot claim this one.
    const old = c.leave;
    const current = () => s.clients.has(c) && c.assignment?.owner === p.owner;
    const shownNow = () => current() && c.assignment!.shown;
    const leave = this.deps.subscribe(
      sid,
      {
        lane: "pane",
        owner: {
          id: p.owner,
          pointer: { gestures: deliveredWithMouse(p.mouse), hover: null },
        },
        drawing: current,
        display: { kind: "placed", shown: shownNow },
        frame: (json, done) => {
          if (!current()) {
            done(false);
            return;
          }
          c.frame = json;
          const offered = c.assignment!;
          c.stream.update(offered, json, (delivered) =>
            done(
              delivered &&
                current() &&
                offered.shown &&
                c.assignment === offered,
            ),
          );
        },
        refused: (r) => {
          if (current()) {
            this.remove(s, c);
            c.stream.refused(r.error);
          }
        },
      },
      old ?? undefined,
    );
    if (current()) c.leave = leave;
    else leave();
  }

  private failure(s: Physical, reason: string): void {
    if (s.failure === reason) return;
    s.failure = reason;
    this.deps.log(
      "warn",
      `bar-pane source=${s.source.pane} server=${s.source.server} — ${reason}`,
    );
  }

  private reconcile(s: Physical): void {
    if (this.closed || this.sources.get(paneKey(s.source)) !== s) return;
    const view = this.current(s.source);
    const choice = paneChoice(this.lanes, s.session);
    const off = s.lost || choice === "other";
    const slot = s.slot;
    if (off) {
      if (slot.kind === "managed" && [...s.clients].some((c) => c.assignment))
        slot.phase = "retiring";
      this.refuseAll(
        s,
        s.lost ? "source pane closed" : "tmux pane surface switched off",
      );
    }
    if (
      slot.kind === "managed" &&
      !off &&
      s.session &&
      slot.phase !== "retiring"
    ) {
      for (const c of [...s.clients]) {
        if (
          c.hello.instance !== slot.pane.instance ||
          c.hello.drawing !== slot.pane.drawing
        ) {
          this.remove(s, c);
          c.stream.refused("pane is not the managed drawing instance");
          continue;
        }
        const fact = view?.panes.get(c.hello.drawing);
        if (fact && fact.process?.pid !== c.hello.followerPid) {
          this.remove(s, c);
          c.stream.refused("tmux drawing pane does not run this follower");
          continue;
        }
        if (choice === "pane" || slot.phase === "subscribed") {
          slot.phase = "subscribed";
          this.attach(
            s,
            c,
            s.session,
            fact ?? lastSeen(c.assignment, s.session),
          );
        }
      }
    }
    if (s.busy || !view || (!s.clients.size && choice === "no-view" && !s.lost))
      return;
    const inspect = slot.kind === "discover";
    const retire = off && slot.kind === "managed" && slot.phase !== "retiring";
    const open =
      !off &&
      choice === "pane" &&
      slot.kind === "missing" &&
      slot.allowOpen === true;
    if (!inspect && !retire && !open) {
      if (slot.kind === "missing" && s.clients.size)
        this.refuseAll(s, "no matching managed pane on this server");
      if (
        (s.lost || (!s.session && !s.clients.size)) &&
        slot.kind === "missing"
      )
        this.end(s, "source pane closed");
      return;
    }
    s.busy = true;
    this.deps.clock.detach("reconcile tmux pane " + s.source.pane, async () => {
      try {
        await this.deps.inPane(s.source, async () => {
          if (
            this.closed ||
            this.sources.get(paneKey(s.source)) !== s ||
            s.slot !== slot
          )
            return;
          if (!this.current(s.source)) return;
          if (inspect) {
            const pane = await this.deps.edge.find(s.source, this.deps.host);
            s.slot = pane
              ? {
                  kind: "managed",
                  pane,
                  phase: "waiting",
                  seen:
                    this.current(s.source)?.panes.has(pane.drawing) ?? false,
                }
              : { kind: "missing", allowOpen: slot.allowOpen };
          } else if (retire) {
            if (!s.lost && paneChoice(this.lanes, s.session) !== "other")
              return;
            await this.deps.edge.retire(s.source, this.deps.host, slot.pane);
            s.slot = { kind: "missing", allowOpen: true };
          } else if (
            open &&
            paneChoice(this.lanes, s.session) === "pane" &&
            !s.lost
          ) {
            slot.allowOpen = false;
            const pane = await this.deps.edge.open(
              s.source,
              this.deps.host,
              randomUUID(),
            );
            const seen =
              this.current(s.source)?.panes.has(pane.drawing) ?? false;
            // One acquisition read covers a process that died before the
            // observer ever saw the split. Subsequent changes come from tmux.
            if (
              !seen &&
              !(await this.deps.edge.find(s.source, this.deps.host))
            ) {
              this.failure(s, "drawing pane exited before it enrolled");
              s.slot = { kind: "missing", allowOpen: false };
            } else s.slot = { kind: "managed", pane, phase: "waiting", seen };
          }
        });
      } catch (error) {
        s.busy = false;
        if (s.slot === slot)
          s.slot = {
            kind: "discover",
            allowOpen: open
              ? {
                  retryAfter: this.deps.clock.monotonic() + SPLIT_RETRY_MS,
                }
              : "allowOpen" in slot
                ? slot.allowOpen
                : true,
          };
        this.failure(s, String(error));
        return;
      }
      s.busy = false;
      this.reconcile(s);
    });
  }
}
