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
import type { JsonValue } from "../var-system/types";
import type { Judged } from "../daemon/foundations/judge-run.js";
import type { SessionSighting } from "../daemon/foundations/session-sighting.js";

// [LAW:types-are-the-program] Claude Code's hook payload past the checkpoint,
// as templates read it: the fields it checked, with their types, and every
// other field as Claude Code sent it, so a field Claude Code adds reaches a
// template with no change to the host. The sections the program itself reads
// cross in it unread, and each side reads them where it takes the request.
// [LAW:one-source-of-truth] The hook's session id is the one the checkpoint
// parsed, so the session a template reads is the session every store keys by.
export interface CheckedHookData {
  readonly session_id: SessionId;
  readonly transcript_path: string;
  readonly cwd: string;
  readonly model: {
    readonly id: string;
    readonly display_name: string;
    readonly [field: string]: JsonValue;
  };
  // Both directories absolute; the current one is the request's cwd when the
  // hook leaves it out, and no added directories when it leaves those out.
  readonly workspace: {
    readonly current_dir: string;
    readonly project_dir: string;
    readonly added_dirs: readonly string[];
    readonly [field: string]: JsonValue;
  };
  readonly [field: string]: JsonValue;
}

// A render request that crossed the checkpoint, holding only what it made of
// the request: its hook data (above), its absolute cwd, the client hints it
// took and the ones it refused, its args parsed into `requested` — the config
// inputs it named, its explicit path the `--config` flag over the client's
// `CC_CANDYBAR_CONFIG` hint — and `refusedArgs`, when its client hangs up,
// and how its answer is spelled. `location` is where its directory sits in its repository, which
// the host reads before a renderer takes the request.
// [LAW:types-are-the-program] Two make one. The checkpoint's
// (checkRenderRequest) proves every rule it holds a client's request to. The
// wire's read of one (./wire-brands.ts) proves what the request itself still
// shows, that its directories are absolute, and takes what the host made of
// the client's environment as the host made it.
declare const CHECKED: unique symbol;
export interface CheckedRenderRequest {
  readonly cwd: string;
  readonly hookData: CheckedHookData;
  // The agent-blind sighting the checkpoint translated this request's hook
  // into (session-sighting.ts). Downstream of the checkpoint, identity,
  // workspace, model and facts are read from here, not from the hook shape.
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
