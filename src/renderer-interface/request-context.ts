// The session context a render request carries once it crossed the host's
// checkpoint: the vocabulary both sides of the renderer interface read
// (src/renderer-interface/interface.ts). It imports only types, so neither side runs the
// other's code through it.

import type { RenderOrigin, RequestedOrigin } from "../config-hint";
import type {
  ClientHints,
  RefusedArg,
  RefusedHint,
} from "../daemon/foundations/protocol";
import type { RenderEncoding } from "../render/encodings";
import type { ClientDeadline } from "../daemon/foundations/request-deadline";
import type { SessionId } from "../daemon/foundations/session-id";
import type { HookSections } from "../daemon/foundations/hook-sections";
import type { CheckoutLocation } from "../utils/git-root";
import type { Judged } from "../daemon/foundations/judge-run.js";
import type { SessionSighting } from "../daemon/foundations/session-sighting.js";

// A render request that crossed the checkpoint, holding only what the
// checkpoint made of it: its agent-blind sighting, its absolute cwd, the
// client hints it accepted and refused, its parsed config request (`requested`)
// and `refusedArgs`, its client deadline, and its requested encoding.
// `location` is where its directory sits in its repository, filled by the host
// before a renderer takes the request.
// [LAW:one-source-of-truth][LAW:locality-or-seam] A checked request carries
// only `sighting`, never a second `hookData` map alongside it. Daemon and
// renderer code read identity, workspace, model, and facts from `sighting`;
// raw agent fields for user templates ride unread in `sighting.fields` and are
// projected once at the payload layer.
// [LAW:types-are-the-program] Two make one. The checkpoint's
// (checkRenderRequest) proves every rule it holds a client's request to. The
// wire's read of one (./wire-brands.ts) proves what the request itself still
// shows, that its directories are absolute, and takes what the host made of
// the client's environment as the host made it.
declare const CHECKED: unique symbol;
export interface CheckedRenderRequest {
  readonly cwd: string;
  readonly sighting: SessionSighting;
  readonly location?: CheckoutLocation;
  // Where the session's Claude Code keeps its process records, for a request
  // that reports a source pane or its parent process: the client's own
  // report of it, else the default under the home it reported or the
  // account's. A wrong one finds no record, which ties nothing.
  readonly sourceConfigDir?: string;
  readonly deadline: ClientDeadline;
  readonly encoding: RenderEncoding;
  readonly hints: ClientHints;
  readonly refusedHints: readonly RefusedHint[];
  readonly requested: RequestedOrigin;
  readonly refusedArgs: readonly RefusedArg[];
  readonly [CHECKED]: true;
}

// What the checkpoint builds before it stamps it as checked.
export type CheckedRequestFields = Omit<CheckedRenderRequest, typeof CHECKED>;

// [LAW:types-are-the-program] What a session is, as its newest request named
// it, apart from what its client reports now: the config inputs it renders
// from, and Claude Code's directory. Nothing in it moves with a terminal or a
// pane, so the host keeps it across a restart.
export interface DurableContext {
  readonly origin: RenderOrigin;
  readonly claudeConfigDir?: string;
}

// [LAW:types-are-the-program] A session as the host's book holds it: what it
// is, and its newest request heard since the daemon started, whose hints name
// its pane and terminal now. One read back after a restart has no live part
// until the session's next request, so nothing acts in a pane tmux may have
// handed another since.
export interface SessionContext {
  readonly session: SessionId;
  readonly durable: DurableContext;
  readonly live: CheckedRenderRequest | null;
}

// [LAW:one-source-of-truth] The one derivation of what a request says a
// session is, which both sides make of the requests they hear.
export function durableOf(req: CheckedRenderRequest): DurableContext {
  const { claudeConfigDir } = req.hints;
  return {
    origin: req.requested,
    ...(claudeConfigDir !== undefined && { claudeConfigDir }),
  };
}

// A session as a request heard now names it, live.
export function heardContextOf(req: CheckedRenderRequest): SessionContext {
  return {
    session: req.sighting.sessionId,
    durable: durableOf(req),
    live: req,
  };
}

// What a session's view reads of its newest request: the keys its declaration
// reads every keyed lane at, the session among them, and the hook's sections
// its payload composes, as the renderer read them where it took the request.
export interface ViewFacts {
  readonly sighting: SessionSighting;
  readonly sections: HookSections;
  readonly location?: CheckoutLocation;
  readonly cwd: string | undefined;
  // [LAW:locality-or-seam] The parsed client hints, NOT the raw request — this
  // module is downstream of the wire checkpoint and never re-sanitizes.
  readonly hints: ClientHints;
}

// The plugin sources a config declares, by variable name, at the storage
// folder the loader resolved for each: the real path.
export type DeclaredSources = ReadonlyMap<string, string>;

// What a session's renderer subscribes to: its config's plugin sources, and
// the runs its `shell` and `file` sources name, by digest, as the host judged
// each one, and its environment variables.
export interface Subscribed {
  readonly plugins: DeclaredSources;
  readonly runs: ReadonlyMap<string, Judged>;
  // The variables its `env` sources name, sorted.
  readonly env: readonly string[];
  // The kinds of source it asked read that this host has no read for,
  // sorted.
  readonly unknown: readonly string[];
}
