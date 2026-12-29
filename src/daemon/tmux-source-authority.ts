import { paneIn, paneKey, type TmuxHint } from "../tmux-hint.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { SessionId } from "./foundations/session-id.js";
import { failureOf } from "./foundations/host-failure.js";
import type { PaneFacts, PaneProcess } from "./pane-visibility.js";

export { createTmuxSourceEdges } from "./tmux-source-edge.js";

// [LAW:one-source-of-truth] The visibility view, as far as the authority reads it.
interface ServerView {
  readonly serverPid: number;
  readonly panes: ReadonlyMap<string, Pick<PaneFacts, "process">>;
}

// [LAW:types-are-the-program] One claim, one bar, for every agent: a
// claim names the session and the agent process its reporter names for
// it, and it is confirmed by that process standing in the pane's
// foreground. No agent is a privileged consumer of this bar: a reporter
// that can name its agent's process — Claude Code's client naming its
// parent, a feeder naming the process it watches — meets the same proof,
// and a claim that names no process cannot be expressed.
export interface SourceClaim {
  readonly sid: SessionId;
  readonly pid: number;
}

// A confirmed proof names the claimed process that stood, and the pane's
// foreground process it stood through: itself, or the pty wrapper that shows
// it.
export type SourceProof =
  | {
      readonly kind: "confirmed";
      readonly sid: SessionId;
      readonly pid: number;
      readonly through: number;
    }
  | { readonly kind: "unknown"; readonly reason: string };

export interface SourceEdges {
  inspect(
    pane: PaneProcess,
    claims: readonly SourceClaim[],
  ): Promise<SourceProof>;
}

// [LAW:one-source-of-truth] A claim speaks for one process, and a process
// shows one session at a time: the newest report for a process replaces
// the session an older report named for it, as a /clear replaces the
// session its process shows. Claims key by process, not by session.
const claimKey = (claim: SourceClaim): string => JSON.stringify([claim.pid]);
// Two servers at one socket can each hold a pane %0; a log line names which.
const describe = ({ socket, server, pane }: TmuxHint) =>
  `pane ${pane} on ${socket} (server ${server})`;

// A pane's process is its pid on its tty: a pid reused on another terminal
// is another process, and no process is the same as none.
const sameTerminalProcess = (
  a: PaneProcess | null,
  b: PaneProcess | null,
): boolean => a !== null && b !== null && a.pid === b.pid && a.tty === b.tty;

// Bound an unresolved source independently of the contents of client packets.
const MAX_PENDING_CLAIMS = 256;

interface Held {
  readonly source: TmuxHint;
  readonly claims: Map<string, SourceClaim>;
  physical: PaneProcess | null;
  located: boolean;
  owner: ({ sid: SessionId; claimant: number } & PaneProcess) | null;
  version: number;
  running: Promise<void> | null;
  reason: string | null;
}

// [LAW:one-source-of-truth] A render names a candidate. Only the agent
// process a claim names, standing in the addressed pane's foreground,
// elects it.
export class TmuxSourceAuthority {
  private closed = false;
  private readonly held = new Map<string, Held>();
  private readonly views = new Map<string, ServerView>();

  constructor(
    private readonly deps: SourceEdges & {
      confirmed(source: TmuxHint, sid: SessionId | null): void;
      log: DaemonLogger;
    },
  ) {}

  session(
    source: Pick<TmuxHint, "socket" | "server" | "pane">,
  ): SessionId | null {
    return this.held.get(paneKey(source))?.owner?.sid ?? null;
  }

  // A later request can lose its tmux hint while an earlier genuine
  // candidate awaits its process check. The host keeps observing that pane
  // until it positively holds no Claude, being gone or running no process,
  // or no interested session claims it.
  candidates(
    source: Pick<TmuxHint, "socket" | "server" | "pane">,
    unavailable = false,
  ): ReadonlySet<SessionId> {
    const held = this.held.get(paneKey(source));
    const view = this.views.get(source.socket);
    if (
      !held ||
      (view && !paneIn(view, source)?.process) ||
      (unavailable && !held.located)
    )
      return new Set();
    const sessions = new Set([...held.claims.values()].map((c) => c.sid));
    if (held.owner) sessions.add(held.owner.sid);
    return sessions;
  }

  // [LAW:effects-at-boundaries] Retrying an uncertain split is an effect.
  // Its permission comes from this exact invocation, freshly checked apart
  // from any earlier genuine claims still held for the source.
  async verifies(source: TmuxHint, claim: SourceClaim): Promise<boolean> {
    const key = paneKey(source);
    const held = this.held.get(key);
    if (!held?.physical || held.owner?.sid !== claim.sid) return false;
    const physical = held.physical;
    const version = held.version;
    const proof = await this.deps.inspect(physical, [claim]);
    // [LAW:no-silent-failure] A retry that ends unconfirmed says why.
    if (proof.kind === "unknown")
      this.deps.log("warn", `source ${describe(source)}: ${proof.reason}`);
    return (
      held.version === version &&
      held.physical === physical &&
      proof.kind === "confirmed" &&
      proof.sid === claim.sid
    );
  }

  report(source: TmuxHint, claim: SourceClaim): Promise<void> {
    if (this.closed) return Promise.resolve();
    const key = paneKey(source);
    let held = this.held.get(key);
    if (!held) {
      held = {
        source,
        claims: new Map(),
        physical: null,
        located: false,
        owner: null,
        version: 0,
        running: null,
        reason: null,
      };
      this.held.set(key, held);
      this.locate(held, this.views.get(source.socket) ?? null);
    }
    const id = claimKey(claim);
    if (held.claims.get(id)?.sid === claim.sid) {
      if (held.running) return held.running;
      // A failure before reading the tty leaves nothing to wake this
      // proof. A new report can recover it without an idle timer.
      return held.reason !== null ? this.changed(held) : Promise.resolve();
    }
    // Retain interleaved reports, but always admit a new candidate.
    // Eviction cannot confer or erase ownership.
    if (!held.claims.has(id) && held.claims.size >= MAX_PENDING_CLAIMS) {
      const oldest = held.claims.keys().next();
      if (!oldest.done) held.claims.delete(oldest.value);
    }
    held.claims.set(id, claim);
    return this.changed(held);
  }

  observed(socket: string, view: ServerView | null): void {
    if (this.closed) return;
    if (view) this.views.set(socket, view);
    else this.views.delete(socket);
    for (const held of this.held.values()) {
      if (held.source.socket === socket) this.locate(held, view);
    }
  }

  // A read server locates the pane's foreground process: the same one as
  // before changes nothing, and the owner stays only while it is that process.
  private locate(held: Held, view: ServerView | null): void {
    // [LAW:no-silent-failure] A server the host cannot read locates no
    // process and says nothing of who owns the pane, so ownership stands.
    if (view === null) {
      held.physical = null;
      this.refresh(held);
      return;
    }
    const fact = paneIn(view, held.source);
    held.located = fact !== undefined;
    const pane = fact?.process ?? null;
    if (pane !== null && sameTerminalProcess(held.physical, pane)) return;
    if (!sameTerminalProcess(held.owner, pane))
      this.clearOwner(
        held,
        pane === null
          ? "the pane runs no process"
          : "the pane runs another process",
      );
    held.physical = pane;
    this.refresh(held);
  }

  private refresh(held: Held): void {
    this.changed(held).catch((error: unknown) => {
      this.deps.log(
        "error",
        `source ${describe(held.source)}: ${failureOf(error).message}`,
      );
    });
  }

  private changed(held: Held): Promise<void> {
    held.version++;
    if (held.running) return held.running;
    if (!held.physical || !held.claims.size) return Promise.resolve();
    const work = Promise.withResolvers<void>();
    held.running = work.promise;
    void this.check(held).then(work.resolve, work.reject);
    return work.promise;
  }

  private async check(held: Held): Promise<void> {
    try {
      while (held.physical && held.claims.size) {
        const version = held.version;
        let proof: SourceProof;
        try {
          proof = await this.deps.inspect(held.physical, [
            ...held.claims.values(),
          ]);
        } catch (error) {
          proof = { kind: "unknown", reason: failureOf(error).message };
        }
        // [LAW:no-ambient-temporal-coupling] A replaced server, foreground
        // pane or candidate set invalidates every outstanding read.
        if (version !== held.version) continue;
        if (proof.kind === "unknown") {
          if (held.reason !== proof.reason)
            this.deps.log(
              "warn",
              `source ${describe(held.source)}: ${proof.reason}`,
            );
          held.reason = proof.reason;
        } else {
          const was = held.owner;
          if (was?.sid !== proof.sid || was.claimant !== proof.pid) {
            if (was && was.sid !== proof.sid)
              for (const [key, claim] of held.claims)
                if (claim.sid === was.sid) held.claims.delete(key);
            this.elect(
              held,
              { sid: proof.sid, claimant: proof.pid, ...held.physical },
              `process ${proof.pid} stands in the pane through process ${proof.through}`,
            );
          }
          held.reason = null;
        }
        if (version === held.version) break;
      }
    } finally {
      held.running = null;
    }
  }

  private clearOwner(held: Held, why: string): void {
    if (held.owner !== null) this.elect(held, null, why);
  }

  // [LAW:single-enforcer] Every change of a pane's owner, which decides whose
  // bar the pane and its window show.
  // [LAW:nothing-unseen] Each one is logged, with the owner it replaced and
  // why.
  private elect(held: Held, owner: Held["owner"], why: string): void {
    const was = held.owner?.sid;
    held.owner = owner;
    this.deps.log(
      "info",
      `source ${describe(held.source)}: owner ${
        owner ? `sid=${JSON.stringify(owner.sid)}` : "none"
      } was=${was ? JSON.stringify(was) : "none"}: ${why}`,
    );
    this.deps.confirmed(held.source, owner?.sid ?? null);
    // A proved agent can move panes. Another agent can independently
    // resume the very same conversation, including through a pty wrapper.
    if (owner)
      for (const other of this.held.values())
        if (other !== held && other.owner?.claimant === owner.claimant)
          this.release(other.source);
  }

  // [LAW:one-source-of-truth] Sessions whose agent ended claim no pane: their
  // claims go, a pane one of them owns is given up (its bar retires with it),
  // and a read already under way on such a pane, which may still name one, is
  // stale. A pane none of them named is left as it is.
  sessionsEnded(
    sids: ReadonlySet<SessionId>,
    processes: ReadonlySet<number> = new Set(),
  ): void {
    for (const held of this.held.values()) {
      const named = [...held.claims].filter(
        ([, claim]) => sids.has(claim.sid) || processes.has(claim.pid),
      );
      for (const [key] of named) held.claims.delete(key);
      const owned =
        held.owner !== null &&
        (sids.has(held.owner.sid) || processes.has(held.owner.claimant));
      if (owned) this.clearOwner(held, "its agent ended");
      if (owned || named.length > 0) this.refresh(held);
    }
  }

  release(source: TmuxHint): void {
    const key = paneKey(source);
    const held = this.held.get(key);
    if (!held) return;
    this.held.delete(key);
    held.version++;
    held.physical = null;
    held.claims.clear();
    this.clearOwner(held, "the pane is released");
  }

  close(): void {
    this.closed = true;
    for (const held of this.held.values()) this.release(held.source);
    this.views.clear();
  }
}
