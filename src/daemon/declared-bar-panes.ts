import { randomUUID } from "node:crypto";
import { runInAction } from "mobx";
import type { DeclaredLane } from "../config/lanes.js";
import { deliveredWithMouse } from "../bar-pane/pointer.js";
import type { TmuxHint } from "../tmux-hint.js";
import {
  paneKey,
  SERVER_REPLACED,
  sighting,
  type SessionPane,
} from "../tmux-hint.js";
import type { Timekeeper } from "../time.js";
import type { DaemonLogger } from "../utils/logger.js";
import { splitRowsOf, type SplitRows } from "../utils/statusline-extent.js";
import type { SessionId } from "./foundations/session-id.js";
import {
  WINDOW_SERVER_REPLACED,
  type WindowDemand,
} from "./window-followers.js";
import type { Subscriber } from "./frame-feed.js";
import type { BarPaneHost, BarPaneEdge, ManagedPane } from "./lane-setup.js";
import type {
  PaneHello,
  PanePlacement,
  PaneStream,
} from "./pane-subscription.js";
import {
  runsProcess,
  type PaneFacts,
  type TmuxServerView,
} from "./pane-visibility.js";
import type { StripSplits } from "./strip-splits.js";

// [LAW:types-are-the-program] Whether a session's renderer is the tmux pane,
// another one, or unknown while the session has no view to say.
type PaneChoice = "pane" | "other" | "no-view";
const paneChoice = (declared: DeclaredLane | undefined): PaneChoice =>
  declared === undefined
    ? "no-view"
    : declared.lane === "pane"
      ? "pane"
      : "other";

interface Dependencies {
  paneOf(sid: SessionId): SessionPane;
  host: BarPaneHost;
  edge: BarPaneEdge;
  clock: Pick<Timekeeper, "detach" | "monotonic">;
  log: DaemonLogger;
  windows(desired: ReadonlyMap<SessionId, WindowDemand>): void;
  subscribe(sid: SessionId, sub: Subscriber, replaces?: () => void): () => void;
  announce(): void;
  interest(source: TmuxHint): () => void;
  inPane<T>(source: TmuxHint, action: () => Promise<T>): Promise<T>;
  strips: Pick<StripSplits, "report" | "reported">;
}

// [LAW:one-source-of-truth] The rows Claude's pane and a bar pane divide,
// while the bar pane is a strip of it: in Claude's window, directly below
// Claude's pane and under its columns, so the bar pane's height moves Claude's
// by as much. A zoom shows one of the two whole, a floating pane sits over
// the tiles, and a bar pane anywhere else takes none of Claude's rows.
function stripSplit(
  view: TmuxServerView,
  source: string,
  drawing: string,
): SplitRows | null {
  const claude = view.panes.get(source);
  const bar = view.panes.get(drawing);
  if (!claude?.tile || !bar?.tile || claude.zoomed) return null;
  const above = claude.tile;
  const below = bar.tile;
  const strip =
    below.window === above.window &&
    below.top === above.top + above.height + 1 &&
    below.left < above.left + above.width &&
    above.left < below.left + below.width;
  return strip ? splitRowsOf(above.height + below.height) : null;
}

interface Client {
  hello: PaneHello;
  stream: PaneStream;
  release: () => void;
  assignment: PanePlacement | null;
  leave: (() => void) | null;
  frame: string | null;
}
// Unknown discovery blocks opening. A missing pane can be opened once; a
// process that failed before hello stays failed until demand changes.
// A split command may fail after tmux committed it. A later confirmed report
// must rediscover the pane before retrying the split.
type OpenPermission = boolean | { retryAfter: number };
const SPLIT_RETRY_MS = 1000;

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
  private lanes: Readonly<Record<SessionId, DeclaredLane>> = {};
  private closed = false;
  constructor(private readonly deps: Dependencies) {}

  // [LAW:single-enforcer] Every change to what the split is read from (a
  // read of a server, a bar pane taking or leaving a session) measures each
  // session's bar pane strip again here, from the host's one read of their
  // server. The bar pane's height follows its frame. At the foot of its
  // column it takes its rows from Claude's pane, so their sum holds still
  // where the pane's own rows would not.
  private measure(): void {
    const held = this.deps.strips.reported("pane");
    const next = new Map<SessionId, SplitRows | null>();
    for (const s of this.sources.values()) {
      const view = this.current(s.source);
      for (const c of s.clients)
        if (c.assignment !== null)
          next.set(
            c.assignment.session,
            // [LAW:no-silent-failure] A server the host cannot read now
            // leaves the strip where its last read found it: unknown, not
            // gone.
            view === undefined
              ? (held.get(c.assignment.session) ?? null)
              : stripSplit(view, s.source.pane, c.hello.drawing),
          );
    }
    // A session no bar pane draws holds no bar pane strip.
    runInAction(() => {
      for (const sid of new Set([...held.keys(), ...next.keys()]))
        this.deps.strips.report("pane", sid, next.get(sid) ?? null);
    });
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
      paneChoice(this.lanes[session]) !== "pane" ||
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
            paneChoice(this.lanes[session]) === "pane" &&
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

  declare(lanes: Readonly<Record<SessionId, DeclaredLane>>): void {
    const prior = this.lanes;
    this.lanes = lanes;
    for (const s of this.sources.values()) {
      if (
        s.session &&
        paneChoice(prior[s.session]) !== paneChoice(lanes[s.session]) &&
        "allowOpen" in s.slot
      )
        s.slot.allowOpen = true;
      this.reconcile(s);
    }
    this.reported();
  }
  reported(): void {
    const windows = new Map<SessionId, WindowDemand>();
    for (const [sid, declared] of Object.entries(this.lanes) as Array<
      [SessionId, DeclaredLane]
    >) {
      if (declared.lane !== "window") continue;
      const reported = this.deps.paneOf(sid);
      const target: SessionPane =
        reported.kind === "pane" &&
        sighting(this.views.get(reported.hint.socket), reported.hint).kind ===
          "replaced"
          ? { kind: "refused", reason: WINDOW_SERVER_REPLACED }
          : reported;
      const owner =
        target.kind === "pane" &&
        this.sources.get(paneKey(target.hint))?.session;
      if (!owner || owner === sid) windows.set(sid, { target });
    }
    this.deps.windows(windows);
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
    this.measure();
    // A window follows the pane its session reported, which a changed view can
    // make gone.
    this.reported();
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

  private remove(s: Physical, c: Client): void {
    s.clients.delete(c);
    c.assignment = null;
    this.measure();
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
    fact: PaneFacts | undefined,
  ): void {
    const previous = c.assignment;
    const shown = fact?.shown ?? false,
      mouse = fact?.mouse ?? false,
      zoomed = fact?.zoomed ?? false;
    const samePointer =
      previous?.session === sid &&
      previous.shown === shown &&
      previous.mouse === mouse;
    if (samePointer && previous.zoomed === zoomed) return;
    const p: PanePlacement = {
      session: sid,
      shown,
      mouse,
      zoomed,
      owner: samePointer ? previous.owner : randomUUID(),
    };
    s.failure = null;
    c.assignment = p;
    this.measure();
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
    const leave = this.deps.subscribe(
      sid,
      {
        lane: "pane",
        owner: {
          id: p.owner,
          pointer: { gestures: deliveredWithMouse(p.mouse), hover: null },
        },
        drawing: current,
        presenting: () => current() && c.assignment!.shown,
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
    const choice = s.session ? paneChoice(this.lanes[s.session]) : "no-view";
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
        if (
          (choice === "pane" || slot.phase === "subscribed") &&
          (fact || c.assignment)
        ) {
          slot.phase = "subscribed";
          this.attach(s, c, s.session, fact);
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
            if (
              !s.lost &&
              s.session &&
              paneChoice(this.lanes[s.session]) !== "other"
            )
              return;
            await this.deps.edge.retire(s.source, this.deps.host, slot.pane);
            s.slot = { kind: "missing", allowOpen: true };
          } else if (
            open &&
            s.session &&
            paneChoice(this.lanes[s.session]) === "pane" &&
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
