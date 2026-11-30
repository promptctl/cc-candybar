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

export interface SourceClaim {
  readonly sid: SessionId;
  readonly parentPid?: number;
  readonly configDir: string;
}

export type SourceProof = (
  | { readonly kind: "confirmed"; readonly sid: SessionId }
  | { readonly kind: "unknown"; readonly reason: string }
) & { readonly outside?: readonly SourceClaim[] };

export interface SourceEdges {
  inspect(
    pane: PaneProcess,
    claims: readonly SourceClaim[],
    watch: (files: readonly string[]) => void,
  ): Promise<SourceProof>;
  watch(file: string, changed: () => void): () => void;
}

const claimKey = ({ sid, parentPid, configDir }: SourceClaim) =>
  JSON.stringify([sid, parentPid, configDir]);
// Two servers at one socket can each hold a pane %0; a log line names which.
const describe = ({ socket, server, pane }: TmuxHint) =>
  `pane ${pane} on ${socket} (server ${server})`;

// Bound an unresolved source independently of the contents of client packets.
const MAX_PENDING_CLAIMS = 256;

interface Held {
  readonly source: TmuxHint;
  readonly claims: Map<string, SourceClaim>;
  readonly watches: Map<string, () => void>;
  physical: PaneProcess | null;
  located: boolean;
  owner: ({ sid: SessionId } & PaneProcess) | null;
  version: number;
  running: Promise<void> | null;
  reason: string | null;
}

// [LAW:one-source-of-truth] A render names a candidate. Only the foreground
// Claude process in the addressed pane and that process's own record elect it.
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

  // [LAW:one-source-of-truth] exception: an older bar pane's `pane-session`
  // names a socket and a pane and no server, because the hint it was built
  // against did not carry one. It is answered for the one server whose pane
  // holds that name now; a replaced server's entry that a session's last
  // request still names is not a second holder, and with two live ones no
  // session is known. Ends when no bar pane is left that was started before
  // the hint carried a server.
  sessionAt(socket: string, pane: string): SessionId | null {
    const view = this.views.get(socket);
    const holders = [...this.held.values()].filter(
      ({ source }) =>
        source.socket === socket &&
        source.pane === pane &&
        (!view || paneIn(view, source)),
    );
    return holders.length === 1 ? this.session(holders[0]!.source) : null;
  }

  // A later request can lose its tmux hint while an earlier genuine
  // candidate awaits its process record. The host keeps observing that pane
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
    const proof = await this.deps.inspect(physical, [claim], () => {});
    return (
      held.version === version &&
      held.physical === physical &&
      proof.kind === "confirmed" &&
      proof.sid === claim.sid
    );
  }

  report(
    source: TmuxHint,
    sid: SessionId,
    parentPid: number | undefined,
    configDir: string,
  ): Promise<void> {
    if (this.closed) return Promise.resolve();
    const key = paneKey(source);
    let held = this.held.get(key);
    if (!held) {
      held = {
        source,
        claims: new Map(),
        watches: new Map(),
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
    const claim = { sid, parentPid, configDir };
    const id = claimKey(claim);
    if (held.claims.has(id)) {
      if (held.running) return held.running;
      // A failure before reading the tty can leave no watched record to
      // wake this proof. A new report can recover it without an idle timer.
      return held.reason !== null && !held.watches.size
        ? this.changed(held)
        : Promise.resolve();
    }
    // Retain interleaved reports across atomic record replacement, but
    // always admit a new candidate. Eviction cannot confer or erase ownership.
    if (held.claims.size >= MAX_PENDING_CLAIMS) {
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

  private locate(held: Held, view: ServerView | null): void {
    const fact = view && paneIn(view, held.source);
    if (view) held.located = fact !== undefined;
    const pane = fact?.process ?? null;
    const previous = held.physical;
    if (view && pane && previous?.pid === pane.pid && previous.tty === pane.tty)
      return;
    if (
      view &&
      (!pane ||
        (held.owner &&
          (held.owner.pid !== pane?.pid || held.owner.tty !== pane?.tty)) ||
        (previous &&
          (previous.pid !== pane?.pid || previous.tty !== pane?.tty)))
    )
      this.clearOwner(held);
    held.physical = pane ? { pid: pane.pid, tty: pane.tty } : null;
    this.watch(held, []);
    this.refresh(held);
  }

  private watch(held: Held, files: readonly string[]): void {
    const next = new Set(files);
    for (const file of next) {
      if (!held.watches.has(file))
        held.watches.set(
          file,
          this.deps.watch(file, () => {
            this.refresh(held);
          }),
        );
    }
    for (const [file, release] of held.watches) {
      if (!next.has(file)) {
        release();
        held.watches.delete(file);
      }
    }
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
        let watched = false;
        try {
          proof = await this.deps.inspect(
            held.physical,
            [...held.claims.values()],
            (files) => {
              if (held.version === version) {
                this.watch(held, files);
                watched = true;
              }
            },
          );
        } catch (error) {
          proof = { kind: "unknown", reason: failureOf(error).message };
        }
        // [LAW:no-ambient-temporal-coupling] A replaced server, foreground
        // pane, record or candidate set invalidates every outstanding read.
        if (version !== held.version) continue;
        if (!watched) this.watch(held, []);
        for (const outside of proof.outside ?? [])
          held.claims.delete(claimKey(outside));
        if (proof.kind === "unknown") {
          if (held.reason !== proof.reason)
            this.deps.log(
              "warn",
              `source ${describe(held.source)}: ${proof.reason}`,
            );
          held.reason = proof.reason;
        } else {
          const was = held.owner;
          if (!was || was.sid !== proof.sid) {
            held.owner = { sid: proof.sid, ...held.physical };
            if (was && was.sid !== proof.sid)
              for (const [key, claim] of held.claims)
                if (claim.sid === was.sid) held.claims.delete(key);
            this.deps.confirmed(held.source, proof.sid);
          }
          held.reason = null;
          if (
            [...held.claims.values()].every((claim) => claim.sid === proof.sid)
          )
            this.watch(held, []);
        }
        if (version === held.version) break;
      }
    } finally {
      held.running = null;
    }
  }

  private clearOwner(held: Held): void {
    const owner = held.owner;
    if (owner) {
      held.owner = null;
      this.deps.confirmed(held.source, null);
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
    this.watch(held, []);
    this.clearOwner(held);
  }

  close(): void {
    this.closed = true;
    for (const held of this.held.values()) this.release(held.source);
    this.views.clear();
  }
}
