import type { RequestId } from "../../renderer-interface/interface.js";
import path from "path-browserify";
import type { Duplex } from "node:stream";
import type { RenderHookData } from "../../utils/claude";
import type { StatsSnapshot } from "./stats-snapshot";
import type { HitMap } from "../../render/hit-map.js";
import type { DebugSnapshot, DebugWhat } from "./debug-types";
import type { RecordingCommand } from "./recording-command.js";
import {
  isMalformedTmux,
  malformedTmuxError,
  type TmuxClientFacts,
  type TmuxState,
} from "../../tmux-hint";
import { TERMINAL_ENV_VARS, type TerminalEnvHint } from "../../terminal-hint";
import {
  CLIENT_KINDS,
  type ClientHint,
  type ClientKind,
} from "../../client-hint";
import type { Lane } from "../../config/lanes";
import type { WireFrame } from "../../render/frame";
import type { RenderEncoding } from "../../render/encodings";
import type { Timekeeper } from "../../time";
import type { JsonValue } from "../../var-system/types";

// [LAW:types-are-the-program] PROTOCOL_VERSION encodes one thing:
// "old-client × new-daemon (or vice versa) cannot communicate." It moves on
// BREAKING changes only — never on additive ones. The two cases are
// genuinely different theorems and the version field carries the stronger:
// incompatibility, not growth.
//
// **Additive** (no bump):
//   - Adding a new request `kind`. Old daemons reject the unknown kind via
//     the existing BAD_REQUEST fallthrough; old clients never send it.
//   - Adding a new optional field that older parsers ignore safely.
//   - Adding a new response variant produced only in response to a new kind
//     or a new request field.
//
// **Breaking** (bump):
//   - Changing the semantics or required shape of an existing kind.
//   - Removing a kind or field old clients depend on.
//   - Renaming a wire field.
//
// The 452-corpse precedent (kz8.5) makes this discipline load-bearing: every
// bump forces every running statusbar through VERSION_MISMATCH until the host
// moves to the install's new bundle (the binary watch's next sample after the
// install rewrites its record), because the spiral-breaker contract refuses to
// kick on a permanent error. A bump for an additive change taxes every user with
// blank-statusbar minutes for a feature their session doesn't even use.
// Don't bump for growth.
export const PROTOCOL_VERSION = 5;
export const SESSION_RENDER_KIND = "render-session";
export const ENVIRONMENT_NEEDED = "environment";
// The precise v3 refusal that proves an older host did not draw a frame.
export const UNKNOWN_REQUEST_KIND = "unknown kind";

// [LAW:one-source-of-truth] A statusline client's budgets: how long its
// connect may take, and how long its render round trip has. Wire facts, read
// by the client that spends them and the daemon that answers inside them
// (src/daemon/foundations/request-deadline.ts). Mirrored by the Rust client
// (rust-client/src/main.rs) and diffed by scripts/check-protocol.mjs, which
// anchors on these declarations.
export const CONNECT_TIMEOUT_MS = 50;
export const TOTAL_BUDGET_MS = 150;

export interface RenderRequest {
  v: number;
  kind: "render";
  hookData: RenderHookData;
  // The client's own path, then the flags the statusline command gave it —
  // the native binary's, the Node script's, never the node interpreter's.
  // The config flags following it are parsed by the host, which reports
  // refused arguments in the bar (parseRenderArgs, render-checkpoint.ts).
  args: string[];
  cwd: string;
  // When the client hangs up, in epoch milliseconds: the daemon's wait for
  // this request's world state ends early enough to draw before it
  // (src/daemon/foundations/request-deadline.ts). Absent from a client too old to state
  // one. Never a hint: it is new on every request, and the hints are recorded
  // per session whenever they change.
  deadline?: number;
  // The environment Claude Code gave the client: its set variables. The host
  // keeps it with the session and runs the session's programs in it; it is
  // never a hint, because no renderer input may carry it (keys and tokens).
  // Required of every sender here, though the checkpoint still meets a
  // client too old to send it.
  env: Record<string, string>;
  envKey?: string;
  // ─── Client hints ────────────────────────────────────────────────────────
  // [LAW:single-enforcer] Facts only the LIVE CLIENT can observe, captured at
  // the trust boundary and trusted by the daemon. The daemon is detached and
  // one-per-user, so its own env answers for whichever shell spawned it —
  // possibly a different session, possibly hours ago. Every field below is
  // typed here but arrives as untrusted JSON: callers MUST route the request
  // through parseClientHints at the receive boundary, never read these
  // directly. See the ClientHints doc block for the absence semantics.
  parentPid?: number;
  termCols?: number;
  termRows?: number;
  ssh?: boolean;
  // What a client says of its tmux: the facts alone, which cannot name the
  // server. A host built for the environment snapshot takes none of it but
  // `null`, and reads the session's own environment instead; an older host
  // takes the facts.
  tmux?: TmuxClientFacts | null;
  configEnv?: string;
  claudeConfigDir?: string;
  terminalEnv?: TerminalEnvHint;
  attachPid?: number;
  client?: ClientHint;
}

// [LAW:types-are-the-program] A render as a script or harness asks for it.
// `RenderRequest` stays what the shipped clients send, key for key, which
// scripts/check-protocol.mjs diffs against the native client, and they never
// send this: absent is `ansi`.
export interface ReaderRenderRequest extends RenderRequest {
  encoding?: RenderEncoding;
}

// A short-lived relay can refer to the environment the host already heard for
// this session. Only facts independent of that snapshot travel on every tick.
export type SessionRenderRequest = Pick<
  ReaderRenderRequest,
  | "v"
  | "hookData"
  | "args"
  | "cwd"
  | "deadline"
  | "encoding"
  | "parentPid"
  | "termCols"
  | "termRows"
  | "client"
> & { kind: typeof SESSION_RENDER_KIND; envKey: string };

// [LAW:locality-or-seam] The seam for "a fact the daemon cannot observe about
// the session it is rendering for". `termCols` established the pattern; `ssh`
// and `termRows` (the terminal's height) followed it, and the
// documented-but-unbuilt client-aware `colorCompatibility: "auto"` is the
// next. Naming the set as ONE type is what keeps each addition a field
// rather than another sanitizer, another wire read, and another parameter
// threaded through the render path.
//
// [LAW:parse-dont-validate] This is the stamped type. `RenderRequest`'s
// same-named fields are raw JSON of unknown provenance; a `ClientHints` has
// crossed the checkpoint, so nothing downstream re-checks them.
//
// [LAW:types-are-the-program] Both fields are optional, but they mean
// DIFFERENT things by absence, and each is the strongest true theorem for its
// own fact:
//   • `termCols` / `termRows` absent — the client tried and could not
//     determine that extent (no COLUMNS/LINES, no TTY on stderr). A genuine
//     "unknown", reachable from any client version — and for `termRows` also
//     the old-client case, which reads the same way: no row cap from the
//     client, so the daemon's own ceiling applies.
//   • `ssh` absent — the client did not REPORT. A current client always knows
//     (its own env is total on this question) and so always sends `true` or
//     `false`; absence therefore means one thing only: a client too old to
//     carry the field — a real case, because `cc-candybar install` stages a
//     native binary that does not turn over with the npm package. Collapsing
//     that to `false` here would fuse "we know it's local" with "we don't
//     know" ([LAW:no-silent-failure]); instead it travels onward as an absent
//     payload field, where the DSL input-fallback chain emits the declared
//     default AND records a `last_error` that `cc-candybar vars`
//     surfaces.
//   • `tmux` has FOUR states, and they are never collapsed: absent — the
//     client did not report (too old, same as `ssh`); `null` — the client
//     reported "not in tmux" (total, like `ssh: false`); `{malformed}` — the
//     session is in tmux and its `$TMUX` names no server; a hint — the tmux
//     facts (src/tmux-hint.ts) an act reads to find its pane. A
//     click, which carries no hints of its own, reads its session's newest
//     request's, and none are kept past the daemon's life: what a client
//     reports now is true only while it is running.
//   • `configEnv` absent — the client's shell carries no `CC_CANDYBAR_CONFIG`
//     (or the client is too old to report one; both read the same way: no
//     override from the client, the precedence chain applies). Present, it is
//     the absolute path the client resolved the variable to against its own
//     cwd (detectConfigEnv, src/config-hint.ts); it ranks beneath the config flags,
//     and is never read from the daemon's own env —
//     the override that ticket brandon-config-5g8 measured going nowhere.
//   • `claudeConfigDir` absent — the client's Claude Code runs with no
//     CLAUDE_CONFIG_DIR (or the client is too old to say; both mean the
//     default directory, what every reader assumed before the hint existed).
//     Present, it is the absolute directory the client resolved from it
//     (detectClaudeConfigDir, src/claude-settings.ts) — the one whose
//     settings.json that session's Claude Code reads.
//   • `attachPid` absent — nothing set the attach launcher's variable in the
//     session's environment, so its Claude Code does not run attached (or the
//     request carried no environment, from a client older than the snapshot
//     request, which predates the launcher). Present, it is the pid the
//     launcher set from inside the Claude Code it attached (src/attach-hint.ts),
//     read beside `parentPid` by launcherFollows.
//   • `client` absent — the client did not REPORT what it is: a client too
//     old to carry the field (an install whose client predates its daemon). Present, it is total: the
//     client's kind, the bundle it runs, its build stamp (src/client-hint.ts).
export interface ClientHints {
  readonly parentPid?: number;
  readonly termCols?: number;
  readonly termRows?: number;
  readonly ssh?: boolean;
  readonly tmux?: TmuxState;
  readonly configEnv?: string;
  readonly claudeConfigDir?: string;
  readonly terminalEnv?: TerminalEnvHint;
  readonly attachPid?: number;
  readonly client?: ClientHint;
}

// [LAW:one-source-of-truth] Every field of ClientHints, keyed by the type so
// a new hint is a compile error here until it is listed.
const CLIENT_HINT_FIELDS = Object.keys({
  parentPid: true,
  termCols: true,
  termRows: true,
  ssh: true,
  tmux: true,
  configEnv: true,
  claudeConfigDir: true,
  terminalEnv: true,
  attachPid: true,
  client: true,
} satisfies Record<keyof ClientHints, true>) as ReadonlyArray<
  keyof ClientHints
>;

// [LAW:single-enforcer] The one decision of whether the attach launcher
// follows a session: when the Claude Code that ran this statusline (its
// client's parent) is the one the launcher attached, which set its own pid in
// its environment (src/attach-hint.ts). A stock Claude Code started from
// inside an attached session inherits the mark, and its own pid is not the
// one the mark names.
export const launcherFollows = (
  hints: Pick<ClientHints, "attachPid" | "parentPid">,
): boolean =>
  hints.attachPid !== undefined && hints.attachPid === hints.parentPid;

// [LAW:single-enforcer] The ONE checkpoint where wire-supplied client hints
// become trusted values. Per-field sanitizers stay separate (each fact has its
// own validity rule) but every hint crosses HERE, so a new hint cannot reach
// the render path un-sanitized.
export function parseClientHints(
  req: Partial<Record<keyof ClientHints, unknown>>,
): ClientHints {
  const parentPid = sanitizePid(req.parentPid);
  const termCols = sanitizeTermExtent(req.termCols);
  const termRows = sanitizeTermExtent(req.termRows);
  const ssh = sanitizeSsh(req.ssh);
  const tmux = sanitizeTmux(req.tmux);
  const configEnv = sanitizeAbsolutePath(req.configEnv);
  const claudeConfigDir = sanitizeAbsolutePath(req.claudeConfigDir);
  const terminalEnv = sanitizeTerminalEnv(req.terminalEnv);
  const attachPid = sanitizePid(req.attachPid);
  const client = sanitizeClient(req.client);
  return {
    ...(parentPid !== undefined && { parentPid }),
    ...(termCols !== undefined && { termCols }),
    ...(termRows !== undefined && { termRows }),
    ...(ssh !== undefined && { ssh }),
    ...(tmux !== undefined && { tmux }),
    ...(configEnv !== undefined && { configEnv }),
    ...(claudeConfigDir !== undefined && { claudeConfigDir }),
    ...(terminalEnv !== undefined && { terminalEnv }),
    ...(attachPid !== undefined && { attachPid }),
    ...(client !== undefined && { client }),
  };
}

// [LAW:no-silent-failure] A hint the client SENT that the checkpoint refused
// is not the same fact as one it never sent: the render goes on without it
// (one malformed field must not cost the bar), but the bar and the render
// event say so. The producer that reaches this is a client older than the
// daemon whose hint contract has since tightened (brandon-config-nuq6:
// `configEnv` was raw, now absolute), which would otherwise render a
// different config with no word why. Derived from the raw request and the
// stamped hints, so no sanitizer learns a third state.
// `unaccepted`: the sanitizer refused what the client sent. `malformed-tmux`:
// the host read the session's own `$TMUX` and it names no server, which no
// reinstall of the client changes.
export type RefusedHint =
  | {
      readonly why: "unaccepted";
      readonly hint: keyof ClientHints;
      readonly sent: JsonValue;
    }
  | {
      readonly why: "malformed-tmux";
      readonly hint: "tmux";
      readonly sent: string;
    };

export function refusedHints(
  req: Partial<Record<keyof ClientHints, unknown>>,
  hints: ClientHints,
): readonly RefusedHint[] {
  return [
    ...CLIENT_HINT_FIELDS.filter(
      (k) => req[k] !== undefined && hints[k] === undefined,
    ).map((hint) => ({
      why: "unaccepted" as const,
      hint,
      // [LAW:types-are-the-program] exception: each hint was read off the
      // request's JSON line or detected from its reported environment, so it
      // is JSON; the request's type spells what a client should send.
      sent: req[hint] as JsonValue,
    })),
    ...(isMalformedTmux(hints.tmux)
      ? [
          {
            why: "malformed-tmux" as const,
            hint: "tmux" as const,
            sent: hints.tmux.malformed,
          },
        ]
      : []),
  ];
}

// The error message for the refused hints, null when every sent hint was
// taken.
export function refusedHintsError(
  refused: readonly RefusedHint[],
): string | null {
  const unaccepted = refused.flatMap((r) =>
    r.why === "unaccepted" ? [r] : [],
  );
  const lines = [
    ...(unaccepted.length === 0
      ? []
      : [
          `Client hints refused: ${unaccepted
            .map(({ hint, sent }) => `${hint}=${JSON.stringify(sent)}`)
            .join(
              ", ",
            )} — is the statusline client older than the daemon? Reinstall it (\`cc-candybar install\`, or \`just install-rust\` in a checkout).`,
        ]),
    ...refused.flatMap((r) =>
      r.why === "malformed-tmux" ? [malformedTmuxError(r.sent)] : [],
    ),
  ];
  return lines.length === 0 ? null : lines.join("\n");
}

// An argument in a render request's argv that the render does not act on: a
// flag it does not know, `--config` with no file after it
// (brandon-unfiled-3248.8bz: `parseArgs` without `strict` reads a bare
// `--config` as `true`, which was rendered as no override with no word why),
// or a positional word (only flags reach a render: a positional first word is
// a subcommand, which never gets here).
export interface RefusedArg {
  readonly arg: string;
  readonly why: "unknown" | "no-value" | "positional";
}

// [LAW:types-are-the-program] One line per kind of refusal, keyed by the
// union, so a new kind does not compile until it is said.
const REFUSAL_LINES: Readonly<
  Record<RefusedArg["why"], (args: string) => string>
> = {
  unknown: (args) => `Unknown flags: ${args}`,
  // Only the last `--config` can lack a file, and it wins, so an earlier one
  // that named a file is not applied either.
  "no-value": (arg) => `${arg} names no file — the bar renders with no ${arg}`,
  positional: (args) => `Unexpected arguments: ${args}`,
};

// The error message for the refused arguments, null when every argument
// was taken. Either way the bar renders without them.
export function refusedArgsError(
  refused: readonly RefusedArg[],
): string | null {
  const lines = (
    Object.keys(REFUSAL_LINES) as Array<RefusedArg["why"]>
  ).flatMap((why) => {
    const args = refused.filter((r) => r.why === why).map((r) => r.arg);
    return args.length === 0 ? [] : [REFUSAL_LINES[why](args.join(", "))];
  });
  return lines.length === 0 ? null : lines.join("\n");
}

// [LAW:no-defensive-null-guards] exception: trust boundary, same shape as
// sanitizeTmux. Only the variables of TERMINAL_ENV_VARS are read, each a
// non-empty string as both clients send it; one that is anything else makes
// the whole hint unreported (`undefined`).
export function sanitizeTerminalEnv(v: unknown): TerminalEnvHint | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const set = TERMINAL_ENV_VARS.filter((name) => o[name] !== undefined);
  return set.every((name) => typeof o[name] === "string" && o[name] !== "")
    ? Object.fromEntries(set.map((name) => [name, o[name] as string]))
    : undefined;
}

// A process id: a positive integer, or not reported.
function sanitizePid(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
    ? v
    : undefined;
}

// [LAW:no-defensive-null-guards] exception: trust boundary. Both clients
// resolve the path against their own cwd before sending it, so anything
// but an absolute path is a frame no client of ours builds — "not reported"
// (`undefined`), never a path the daemon would resolve against ITS cwd.
function sanitizeAbsolutePath(v: unknown): string | undefined {
  return typeof v === "string" && path.isAbsolute(v) ? v : undefined;
}

// [LAW:no-defensive-null-guards] exception: trust boundary, same shape as
// sanitizeSsh. `null` is the client's affirmative "not in tmux" and passes
// through as `null`. Facts a client sends cannot name the server, and a pane
// is known by its server, so they are treated as unreported (`undefined`) and
// refused; the host takes a session's pane from its environment (`readTmux`).
export function sanitizeTmux(v: unknown): null | undefined {
  return v === null ? null : undefined;
}

// [LAW:no-defensive-null-guards] exception: trust boundary. The wire is
// untrusted JSON; downstream code treats a terminal extent (cols or rows) as
// an integer in a sane range. Validate once here so the type's promise is
// true. [LAW:one-type-per-behavior] Columns and rows are the same fact about
// two axes — one sanitizer, two call sites.
//
// Pathologically large values are capped (not rejected) so a future
// genuinely-huge terminal still renders — 10000 is two orders of magnitude
// above the largest plausible real terminal on either axis.
const MAX_TERM_EXTENT = 10000;
export function sanitizeTermExtent(v: unknown): number | undefined {
  if (typeof v !== "number") return undefined;
  if (!Number.isFinite(v)) return undefined;
  const n = Math.floor(v);
  if (n <= 0) return undefined;
  return n > MAX_TERM_EXTENT ? MAX_TERM_EXTENT : n;
}

// [LAW:no-defensive-null-guards] exception: trust boundary, same shape as
// sanitizeTermExtent. A non-boolean (absent, or a malformed/hostile frame) is
// NOT coerced to `false` — the three wire states stay three
// ([LAW:no-silent-failure]): true, false, and "no answer from this client".
export function sanitizeSsh(v: unknown): boolean | undefined {
  return typeof v === "boolean" ? v : undefined;
}

export interface ShutdownRequest {
  v: number;
  kind: "shutdown";
}

// A manual `url-handle` request carries the original signed link.
export interface ClickRequest {
  v: number;
  kind: "click";
  url: string;
}

// [LAW:types-are-the-program] A link as the URL handler app forwards it: the
// raw `cc-candybar://` string, nothing split, nothing decoded. The frame is
// versioned by itself (`urlV`), never by PROTOCOL_VERSION: the app is resident
// and knows nothing a release changes, so a daemon upgrade must not refuse it,
// and the daemon accepts every `urlV` it has shipped (URL_FRAME_VERSIONS).
// Not a member of `Request`, which is what the `v` gate admits. Mirrored by
// url-handler/main.swift, the one frame that app spells, and pinned by
// scripts/check-protocol.mjs.
export const URL_FRAME_KIND = "url";
export const URL_FRAME_VERSION = 2;
// Every version a shipped forwarder has written: the ones before the current,
// then the current itself, so a bump cannot refuse the frame it ships.
const EARLIER_URL_FRAME_VERSIONS: readonly number[] = [1];
export const URL_FRAME_VERSIONS: ReadonlySet<number> = new Set([
  ...EARLIER_URL_FRAME_VERSIONS,
  URL_FRAME_VERSION,
]);
// [LAW:dataflow-not-control-flow] Whether the frame's writer reads the host's
// verdict on its link before it hangs up: every version from 2 does, and one
// this daemon does not speak is a newer app's, told why it is refused. A
// version 1 writer hangs up at once, so its verdict goes to no one.
export const awaitsVerdict = (urlV: unknown): boolean =>
  typeof urlV === "number" && urlV >= 2;

// [LAW:types-are-the-program] Where the frame's click copies and opens, which
// the frame says of itself: on the daemon's machine, or on the `desktop`, the
// machine its writer runs on, which is not the daemon's when the link was drawn
// over ssh. A writer says it on every frame; absent reads as the daemon's, for
// a writer older than the field. An older daemon ignores the field, and the
// writer learns that from a verdict with no `desktopActs`. Mirrored by
// url-handler/wire.swift.
export const ACTS_ON_DAEMON = "daemon";
export const ACTS_ON_DESKTOP = "desktop";
export type ActsOn = typeof ACTS_ON_DAEMON | typeof ACTS_ON_DESKTOP;

export interface UrlFrame {
  kind: typeof URL_FRAME_KIND;
  urlV: number;
  url: string;
  actsOn?: ActsOn;
}

// What a click asks of the machine its writer runs on, in the order it asked:
// the text to copy, or a path on the daemon's machine to open.
export type DesktopAct =
  | { readonly kind: "copy"; readonly text: string }
  | { readonly kind: "open"; readonly target: string; readonly file: boolean };

// [LAW:types-are-the-program] The verdict of a click whose acts leave for its
// writer: the link was accepted, and always the acts, in the order asked, even
// when the click then failed, because a click that fails after asking one still
// asked it. The click's failure, whatever it asked, rides as `desktopError`, so
// a failed response says only that the daemon could not take or answer the
// click, and why: the link was refused, or its verdict could not be framed. The
// forward carried it, so the writer tells that reason as the daemon's. A link
// refused is answered by the ordinary refusal, at once, with no acts. No other
// response carries them: the plain ok says so in its type.
// Mirrored by url-handler/wire.swift.
export interface ClickVerdict {
  ok: true;
  output: string;
  desktopActs: readonly DesktopAct[];
  // A partial result: the writer still performs the acts that succeeded.
  desktopError?: string;
}

// [LAW:parse-dont-validate] What came in over the wire, classified once, by
// the connection that read it: the URL handler's frame, or a request the `v`
// gate judges. The connection needs the kind too, since a url frame's writer
// hangs up at once by design, so its socket's close says nothing about its
// click. A url frame's fields stay untrusted JSON here (not a Partial that
// claims their types): the click path reads them, and refuses what it cannot
// read with the click event that says so.
export type Inbound =
  | { readonly kind: "url"; readonly frame: Record<string, unknown> }
  | { readonly kind: "request"; readonly req: Request };

export function classifyInbound(raw: unknown): Inbound {
  return typeof raw === "object" &&
    raw !== null &&
    (raw as { kind?: unknown }).kind === URL_FRAME_KIND
    ? { kind: "url", frame: raw as Record<string, unknown> }
    : { kind: "request", req: raw as Request };
}

export interface StatsRequest {
  v: number;
  kind: "stats";
}

// [LAW:types-are-the-program] The `what` discriminator carries the response
// shape forward — a client requesting "vars" gets vars data, "segments" gets
// segments data, "config" gets config data. No string-keyed lookup on the
// client side; route by structure. See DebugSnapshot in ./debug-types.
export interface DebugRequest {
  v: number;
  kind: "debug";
  what: DebugWhat;
}

export interface RecordingRequest {
  v: number;
  kind: "recording";
  command: RecordingCommand;
}

// [LAW:one-type-per-behavior] A subscription's stream is a stream of
// responses, each in its lane's own encoding: every frame the daemon draws
// for the session whose bytes differ from the last one sent, until the
// subscriber closes the socket. The frames are drawn from the session's latest
// render request (src/daemon/frame-feed.ts), so a session subscribed to before
// its first render streams nothing until that render arrives. A subscription
// names the animation lane it serves (src/config/lanes.ts); the session's own
// settings decide whether that lane may have its frames.
// The distinct measurement request is refused by an older daemon rather
// than accidentally taking over the statusline as a drawing subscriber.
export type SubscribeRequest = { v: number; sessionId: string } & (
  | { kind: "subscribe"; lane: Lane; owner?: OwnerFacts }
  | { kind: "measure-window"; lane: "window"; owner?: never }
);

// [LAW:one-source-of-truth] What a follower says of its pointer, whole: who it
// is (an id it made), the gestures its surface delivers (`hover` among them),
// and the action the pointer last stood on. Sent with the subscribe and
// again, whole, whenever one changes, so the host holds exactly the owner's
// latest and a stream that reconnects restates it.
export interface OwnerFacts {
  id: string;
  gestures: string[];
  hover: string | null;
}

// A change of an owner's facts. The host accepts it from any owner following
// the session, which then holds the session's pointer: an owner that has ended
// follows nothing, and is refused.
export interface PointerRequest {
  v: number;
  kind: "pointer";
  sessionId: string;
  owner: OwnerFacts;
}

// Older pane followers ask for the session confirmed for this physical source.
// Current followers enroll once and receive changes on their stream.
export interface PaneSessionRequest {
  v: number;
  kind: "pane-session";
  socket: string;
  pane: string;
}

export interface PaneHello {
  readonly socket: string;
  readonly source: string;
  readonly drawing: string;
  readonly serverPid: number;
  readonly followerPid: number;
  readonly instance: string;
}

export type PaneEnrollment = PaneHello & { v: number; kind: "pane-enroll" };

export type Request =
  | PaneEnrollment
  | ReaderRenderRequest
  | SessionRenderRequest
  | SubscribeRequest
  | PaneSessionRequest
  | PointerRequest
  | ShutdownRequest
  | StatsRequest
  | ClickRequest
  | RecordingRequest
  | DebugRequest;

export type Response =
  // A render's ANSI, and a lane's frame in the `ansi` encoding.
  | { ok: true; output: string; desktopActs?: never }
  // A lane's frame in the `hit-mapped` encoding: the ANSI and where a pointer
  // can act on it (src/render/encodings.ts).
  | { ok: true; output: string; hits: HitMap; desktopActs?: never }
  | ClickVerdict
  | { ok: true; need: typeof ENVIRONMENT_NEEDED }
  // A render asked for as `encoding: "frame"`, read through `parseFrame`.
  | { ok: true; frame: WireFrame<string> }
  | { ok: true; stats: StatsSnapshot }
  // [LAW:types-are-the-program] DebugSnapshot is itself a discriminated union
  // on `what`, so the response type carries the requested kind through to the
  // client. A `{ ok: true; debug: { what: "vars"; vars: [...] } }` shape is
  // self-describing — the client doesn't need to remember which `what` it sent.
  | { ok: true; debug: DebugSnapshot }
  // A pane-session answer: the session, or null when no request the daemon
  // holds came from that pane.
  | { ok: true; paneSession: string | null }
  // [LAW:types-are-the-program] `daemonV` is the daemon's own
  // PROTOCOL_VERSION, echoed on every error response so the client can render
  // a meaningful diagnostic on VERSION_MISMATCH without parsing the human
  // message. Optional for back-compat: older daemons (or test stubs) that
  // omit it are still parseable by current clients.
  // A TIMEOUT also carries `request`, the request's id: a TIMEOUT abandons
  // the reply, not the work, and a render's or a click's event records the
  // id where its outcome is told. Other kinds write no event, and nor does a
  // request whose frame never arrived. A click's TIMEOUT is the exception to
  // abandoning the reply and not the work: the click was refused unread.
  | {
      ok: false;
      error: string;
      code: Exclude<ErrorCode, "TIMEOUT">;
      daemonV?: number;
    }
  | {
      ok: false;
      error: string;
      code: "TIMEOUT";
      daemonV?: number;
      request: RequestId;
    };

// [LAW:types-are-the-program] The wire-level discriminator splits failures
// into two recovery classes: TIMEOUT is busy — the daemon is alive but slow,
// so a retry on the next tick may succeed, but a respawn cannot: the
// candidate would lose the bind to the live daemon. Every other code is
// permanent — respawning would hit the same response identically (the daemon
// refuses the request for VERSION_MISMATCH or BAD_REQUEST, or fails
// internally for RENDER_FAILED in a way the spawn loop cannot cure). Neither
// class kicks (the spiral-breaker contract). The decision is encoded off this
// code, not off the error string.
// SWITCHED_OFF is a third class: the request is well formed and the daemon
// is healthy, but a setting the user controls refuses it — a subscription
// whose animation lane is off. The same request succeeds once the setting is
// turned on, so a client waits and asks again rather than kicking or giving up.
export type ErrorCode =
  | "VERSION_MISMATCH"
  | "TIMEOUT"
  | "RENDER_FAILED"
  | "BAD_REQUEST"
  | "SWITCHED_OFF";

// [LAW:types-are-the-program] A typed error class for failures that originate
// inside the wire-protocol layer (oversized frame, JSON decode failure).
// Callers in src/daemon/client-transport.ts branch on `e instanceof ProtocolError`
// to classify these as `permanent/malformed_response` — far more robust than
// substring-matching against the message, which would silently drift if
// Node's JSON.parse error wording changes. The class is small but
// load-bearing: it makes the kick-vs-show-error decision a structural
// property of the thrown value, not a property of its english string.
export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

// [LAW:types-are-the-program] A client's own clock running out, carrying which
// clock: "connect" — no listener accepted, so the request was never written;
// "deadline" — it was written and no answer came in time. The kick-vs-busy
// decision (client-transport.ts `interpretException`) and the delivered-or-not
// decision (a click's exit code) route on this value, not on the message,
// which stays "CONNECT_TIMEOUT"/"TIMEOUT" only for logs.
export type TimeoutPhase = "connect" | "deadline";

export class ClientTimeoutError extends Error {
  constructor(readonly phase: TimeoutPhase) {
    super(phase === "connect" ? "CONNECT_TIMEOUT" : "TIMEOUT");
    this.name = "ClientTimeoutError";
  }
}

// 4-byte big-endian length prefix + UTF-8 JSON body. Length-prefix beats
// newline-delimited because error messages may contain embedded newlines and
// we'd rather not parse them out of-band.
//
// [LAW:one-source-of-truth] FRAME_HEADER_BYTES and MAX_FRAME_BYTES are part
// of the wire contract the Rust client mirrors (rust-client/src/main.rs);
// scripts/check-protocol.mjs diffs them, so they must stay named consts.
export const FRAME_HEADER_BYTES = 4;
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export function encodeFrame(value: unknown): Buffer {
  return encodeJsonFrame(JSON.stringify(value));
}

// A frame of JSON already serialized: a pushed frame is serialized once for
// every subscriber.
// [LAW:single-enforcer] The frame cap is the encoder's as it is the reader's:
// a body every reader would refuse is never framed, whoever sends it, as the
// native client's write_frame refuses one (rust-client/src/main.rs).
export function encodeJsonFrame(json: string): Buffer {
  const body = Buffer.from(json, "utf8");
  if (body.length > MAX_FRAME_BYTES)
    throw new ProtocolError(
      `a frame of ${body.length} bytes is past the ${MAX_FRAME_BYTES}-byte cap`,
    );
  const header = Buffer.alloc(FRAME_HEADER_BYTES);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

// [LAW:single-enforcer] The one frame reader, and where a stream of frames
// ends: a frame whose handler asks for no more, the handler's own throw, or
// the first malformed frame, after which the stream is out of step for good.
// Whichever it is, nothing more is read or buffered, so a sender writing on
// past an over-cap header allocates nothing and is refused once. A malformed
// frame reaches `onError` as a ProtocolError, and a handler's throw as itself,
// so a consumer's failure is never read as its peer's malformed frame.
export function makeFrameReader(
  onFrame: (frame: unknown, wireBytes: number) => "more" | "done",
  onError: (err: Error) => void,
): (chunk: Buffer) => void {
  let buf: Buffer | null = Buffer.alloc(0);
  const fail = (err: Error): void => {
    buf = null;
    onError(err);
  };
  return function feed(chunk: Buffer): void {
    if (buf === null) return;
    buf = Buffer.concat([buf, chunk]);
    while (buf !== null && buf.length >= FRAME_HEADER_BYTES) {
      const len = buf.readUInt32BE(0);
      // Hard cap to defend against a runaway sender allocating gigabytes.
      // [LAW:types-are-the-program] ProtocolError carries the discriminator
      // structurally — interpretException routes on `instanceof`, not on a
      // brittle string match against the message body.
      if (len > MAX_FRAME_BYTES)
        return fail(new ProtocolError(`frame too large: ${len}`));
      if (buf.length < FRAME_HEADER_BYTES + len) return;
      const body = buf.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + len);
      buf = buf.subarray(FRAME_HEADER_BYTES + len);
      let frame: unknown;
      try {
        frame = JSON.parse(body.toString("utf8"));
      } catch (e) {
        // JSON.parse throws SyntaxError; wrap as ProtocolError so the
        // recovery class is structurally typed (not message-matched).
        // Preserve the original cause for diagnostic logging.
        const wrapped = new ProtocolError(
          e instanceof Error ? e.message : String(e),
        );
        if (e instanceof Error) {
          wrapped.cause = e;
        }
        return fail(wrapped);
      }
      let next: "more" | "done";
      try {
        next = onFrame(frame, FRAME_HEADER_BYTES + len);
      } catch (e) {
        return fail(e instanceof Error ? e : new Error(String(e)));
      }
      if (next === "done") buf = null;
    }
  };
}

// [LAW:parse-dont-validate] A frame is a response only as an object that says
// `ok`. Anything else (null, an array, an empty object) is a malformed frame:
// the permanent class the native client gives it too, never a kick.
export function parseResponse(frame: unknown): Response {
  if (
    typeof frame === "object" &&
    frame !== null &&
    !Array.isArray(frame) &&
    typeof (frame as { ok?: unknown }).ok === "boolean"
  )
    return frame as Response;
  throw new ProtocolError(
    `a frame that is not a response: ${JSON.stringify(frame)}`,
  );
}

// Send one frame and await one response, giving up at `deadline` (epoch
// milliseconds) — the instant a render request states as its own, so the
// client hangs up when it said it would. Resolves to the parsed response or
// rejects on timeout / parse error / socket error.
export function sendOne(
  sock: Duplex,
  req: Request,
  deadline: number,
  clock: Pick<Timekeeper, "now" | "after">,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    // Encoded before anything is armed: a request past the cap rejects with
    // no timer or listener left behind.
    const out = encodeFrame(req);
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimer();
      // [LAW:locality-or-seam] Only its own: the stream's other listeners are
      // what carry its end and its hang-up, and they aren't this call's.
      sock.off("data", reader);
      sock.off("error", onError);
      sock.off("close", onClose);
      fn();
    };
    const clearTimer = clock.after(
      "reply deadline",
      deadline - clock.now(),
      () => {
        finish(() => {
          sock.destroy();
          reject(new ClientTimeoutError("deadline"));
        });
      },
    );

    const reader = makeFrameReader(
      (frame) => {
        // Parsed before it settles: a frame that is no response throws into
        // the reader's error arm below, and rejects as malformed.
        const resp = parseResponse(frame);
        finish(() => resolve(resp));
        return "done";
      },
      (err) => finish(() => reject(err)),
    );
    const onError = (err: Error): void => finish(() => reject(err));
    const onClose = (): void =>
      finish(() => reject(new Error("socket closed before response")));
    sock.on("data", reader);
    sock.on("error", onError);
    sock.on("close", onClose);

    sock.write(out);
  });
}

// [LAW:no-defensive-null-guards] exception: trust boundary, the shape of
// sanitizeTerminalEnv. A hint whose fields are anything but a known kind, an
// absolute bundle path and a non-empty-or-null stamp is unreported
// (`undefined`) — refused whole, never half-trusted.
export function sanitizeClient(v: unknown): ClientHint | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const { kind, bundle, source } = v as Record<string, unknown>;
  const path = sanitizeAbsolutePath(bundle);
  return (CLIENT_KINDS as readonly unknown[]).includes(kind) &&
    path !== undefined &&
    (source === null || (typeof source === "string" && source !== ""))
    ? { kind: kind as ClientKind, bundle: path, source }
    : undefined;
}

export type PermanentOutcome =
  | {
      kind: "permanent";
      cause: "version_mismatch";
      clientV: number;
      daemonV: number;
    }
  | { kind: "permanent"; cause: "bad_request"; message: string }
  | { kind: "permanent"; cause: "render_failed"; message: string }
  | { kind: "permanent"; cause: "switched_off"; message: string }
  | { kind: "permanent"; cause: "malformed_response"; message: string };

export type Refusal = Extract<Response, { ok: false }>;
