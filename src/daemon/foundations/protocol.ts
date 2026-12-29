import type { RequestId } from "../../renderer-interface/interface.js";
import path from "path-browserify";
import type { Duplex } from "node:stream";
import type { RenderHookData } from "../../utils/claude";
import type { StatsSnapshot } from "./stats-snapshot";
import type { Hover } from "../../click/gesture.js";
import type { HitMap } from "../../render/hit-map.js";
import type { DebugSnapshot, DebugWhat } from "./debug-types";
import type { RecordingCommand } from "./recording-command.js";
import {
  isMalformedTmux,
  malformedTmuxError,
  type TmuxState,
} from "../../tmux-hint";
import type { TerminalEnvHint } from "../../terminal-hint";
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
// [LAW:single-enforcer] The one reading of a reply's `daemonV`, for every
// client that reads one: a protocol version is a positive integer. Mirrored by
// the Rust client, so both runtimes reach the same verdict on the same reply.
export const isProtocolVersion = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= 0xffff_ffff;

export const ENVIRONMENT_NEEDED = "environment";

// [LAW:one-source-of-truth] A statusline client's budgets: how long its
// connect may take, and how long its render round trip has. Wire facts, read
// by the client that spends them and the daemon that answers inside them
// (src/daemon/foundations/request-deadline.ts). Mirrored by the Rust client
// (rust-client/src/main.rs) and diffed by scripts/check-protocol.mjs, which
// anchors on these declarations.
export const CONNECT_TIMEOUT_MS = 50;
export const TOTAL_BUDGET_MS = 150;

// [LAW:single-enforcer] What the live client observes (ObservedHints) rides
// on the request itself: facts no environment snapshot holds. Every observed
// field arrives as untrusted JSON, and the host routes them through
// parseObservedHints at the receive boundary, never reads them directly.
export interface RenderRequest extends ObservedHints {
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
  // (src/daemon/foundations/request-deadline.ts). Absent from a client whose
  // clock is set before 1970. Never a hint: it is new on every request, and the hints are recorded
  // per session whenever they change.
  deadline?: number;
  // The environment Claude Code gave the client: its set variables, and the
  // digest a later request names them by. The host keeps it with the session,
  // runs the session's programs in it and derives the session's hints from
  // it; it is never a hint itself, because no renderer input may carry it
  // (keys and tokens).
  env: Record<string, string>;
  envKey: string;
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
  | keyof ObservedHints
> & { kind: typeof SESSION_RENDER_KIND; envKey: string };

// [LAW:locality-or-seam] The seam for "a fact the daemon cannot observe about
// the session it is rendering for". Naming the set as ONE type is what keeps
// each addition a field rather than another parameter threaded through the
// render path.
//
// [LAW:parse-dont-validate] This is the stamped type, and its two halves
// partition it: the host derives `EnvironmentHints` from the session's
// reported environment and parses `ObservedHints` off the request, so each
// fact has one writer and nothing downstream re-checks it.
//
// [LAW:types-are-the-program] Each field is the strongest true theorem for
// its own fact, and an optional one is absent for one reason only:
//   • `termCols` / `termRows` absent — the client could not determine that
//     extent (no COLUMNS/LINES, no terminal it can read): no cap from the
//     client, so the daemon's own ceiling applies.
//   • `ssh` — whether the session's environment carries a variable sshd sets.
//   • `tmux` — `null` outside tmux, `{malformed}` when the session's `$TMUX`
//     names no server, else the tmux facts (src/tmux-hint.ts) an act reads to
//     find its pane. A click, which carries no hints of its own, reads its
//     session's newest request's, and none are kept past the daemon's life:
//     what a client reports now is true only while it is running.
//   • `configEnv` absent — the session's environment sets no
//     `CC_CANDYBAR_CONFIG`, so the precedence chain applies. Present, it is
//     the absolute path the variable resolves to against the client's cwd
//     (detectConfigEnv, src/config-hint.ts); it ranks beneath the config
//     flags, and is never read from the daemon's own env.
//   • `claudeConfigDir` absent — the session's Claude Code runs with no
//     CLAUDE_CONFIG_DIR: the default directory. Present, it is the absolute
//     directory resolved from it (detectClaudeConfigDir,
//     src/claude-settings.ts) — the one whose settings.json that session's
//     Claude Code reads.
//   • `terminalEnv` — the variables that name the session's terminal
//     (src/terminal-hint.ts), each one it does not set left out.
//   • `attachPid` absent — nothing set the attach launcher's variable in the
//     session's environment, so its Claude Code does not run attached.
//     Present, it is the pid the launcher set from inside the Claude Code it
//     attached (src/attach-hint.ts), read beside `parentPid` by
//     launcherFollows.
//   • `launchId` absent — the session's environment names no launch. Present,
//     it is the id a launcher set in its agent's environment, which every
//     process started from inside that agent inherits, so it names the
//     session's launch only beside a process that is that launch's agent
//     (src/agents/launch-hint.ts).
//   • `parentPid` absent — the client did not name the program that ran it.
//   • `client` absent — the client could not name the bundle it runs.
//     Present, it is total: the client's kind, the bundle it runs, its build
//     stamp (src/client-hint.ts).
export interface ClientHints extends EnvironmentHints, ObservedHints {}

// The hints the session's reported environment holds (environmentHints,
// src/client-hints.ts).
export interface EnvironmentHints {
  readonly ssh: boolean;
  readonly tmux: TmuxState;
  readonly configEnv?: string;
  readonly claudeConfigDir?: string;
  readonly terminalEnv: TerminalEnvHint;
  readonly attachPid?: number;
  readonly launchId?: string;
}

// [LAW:types-are-the-program] The hints a request carries itself: what only
// the live client observes, as the checkpoint parsed it.
export interface ObservedHints {
  readonly parentPid?: number;
  readonly termCols?: number;
  readonly termRows?: number;
  readonly client?: ClientHint;
}

// [LAW:one-source-of-truth] Every observed hint, keyed by the type so a new
// one is a compile error here until it is listed.
const OBSERVED_HINT_FIELDS = Object.keys({
  parentPid: true,
  termCols: true,
  termRows: true,
  client: true,
} satisfies Record<keyof ObservedHints, true>) as ReadonlyArray<
  keyof ObservedHints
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

// [LAW:single-enforcer] The ONE checkpoint where the hints a request carries
// become trusted values. Per-field sanitizers stay separate (each fact has its
// own validity rule) but every observed hint crosses HERE, so a new one cannot
// reach the render path un-sanitized.
export function parseObservedHints(
  req: Partial<Record<keyof ObservedHints, unknown>>,
): ObservedHints {
  const parentPid = sanitizePid(req.parentPid);
  const termCols = sanitizeTermExtent(req.termCols);
  const termRows = sanitizeTermExtent(req.termRows);
  const client = sanitizeClient(req.client);
  return {
    ...(parentPid !== undefined && { parentPid }),
    ...(termCols !== undefined && { termCols }),
    ...(termRows !== undefined && { termRows }),
    ...(client !== undefined && { client }),
  };
}

// [LAW:no-silent-failure] A hint the client SENT that the checkpoint refused
// is not the same fact as one it never sent: the render goes on without it
// (one malformed field must not cost the bar), but the bar and the render
// event say so. Derived from the raw request and the parsed hints, so no
// sanitizer learns a third state.
// `unaccepted`: the sanitizer refused what the client sent. `malformed-tmux`:
// the host read the session's own `$TMUX` and it names no server, which no
// reinstall of the client changes.
export type RefusedHint =
  | {
      readonly why: "unaccepted";
      readonly hint: keyof ObservedHints;
      readonly sent: JsonValue;
    }
  | {
      readonly why: "malformed-tmux";
      readonly hint: "tmux";
      readonly sent: string;
    };

export function refusedHints(
  req: Partial<Record<keyof ObservedHints, unknown>>,
  hints: ClientHints,
): readonly RefusedHint[] {
  return [
    ...OBSERVED_HINT_FIELDS.filter(
      (k) => req[k] !== undefined && hints[k] === undefined,
    ).map((hint) => ({
      why: "unaccepted" as const,
      hint,
      // [LAW:types-are-the-program] exception: each hint was read off the
      // request's JSON line, so it is JSON; the request's type spells what a
      // client should send.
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
            )} — the statusline client sent values the daemon does not accept, so the bar is drawn without them.`,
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

// [LAW:single-enforcer] A process id: a positive safe integer, or not reported.
export function sanitizePid(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
    ? v
    : undefined;
}

// [LAW:no-defensive-null-guards] exception: trust boundary. Both clients
// name their bundle by its absolute path, so anything else is a frame no
// client of ours builds — "not reported" (`undefined`), never a path the
// daemon would resolve against ITS cwd.
function sanitizeAbsolutePath(v: unknown): string | undefined {
  return typeof v === "string" && path.isAbsolute(v) ? v : undefined;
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
// url-handler/wire.swift, the one frame that app spells, and pinned by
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
export interface SubscribeRequest {
  v: number;
  sessionId: string;
  kind: "subscribe";
  lane: Lane;
  owner?: OwnerFacts;
}

// [LAW:one-source-of-truth] What a follower says of its pointer, whole: who it
// is (an id it made), the gestures its surface delivers (`hover` among them),
// and the action the pointer last stood on. Sent with the subscribe and
// again, whole, whenever one changes, so the host holds exactly the owner's
// latest and a stream that reconnects restates it.
export interface OwnerFacts extends Hover {
  id: string;
  gestures: string[];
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

export interface PaneHello {
  readonly socket: string;
  readonly source: string;
  readonly drawing: string;
  readonly serverPid: number;
  readonly followerPid: number;
  readonly instance: string;
}

export type PaneEnrollment = PaneHello & { v: number; kind: "pane-enroll" };

// [LAW:types-are-the-program] What a launcher says of the agent it started, on
// a connection it holds open for the agent's whole life: the connection's end
// is the launch's end, judged by whether the agent's process still runs.
// `birth` sights the session the agent starts as, from where it started and
// the environment it started with. `hold` takes up again a launch whose
// sessions the host already sighted (a launcher whose daemon restarted, a
// relaunched agent), and sights nothing: the agent's next report says which
// session is current.
export interface LaunchRequest {
  v: number;
  kind: "launch";
  // The agent's definition, by id.
  agent: string;
  // The process the launcher started.
  pid: number;
  // The id the launcher gave the launch, which the agent's environment names
  // (src/agents/launch-hint.ts), so every report the agent sends says which launch
  // it belongs to.
  launchId: string;
  launched:
    | {
        kind: "birth";
        sessionId: string;
        cwd: string;
        addedDirs: string[];
        env: Record<string, string>;
        envKey: string;
      }
    // [LAW:one-source-of-truth] A hold that says the environment the agent
    // runs in: a report a feeder relays for the agent carries the feeder's
    // own, so the launch is the one source of the agent's. Every frame of a
    // Node launch after its birth is this form, since a daemon that restarted
    // has forgotten the environment and hears only holds again.
    | { kind: "environment"; env: Record<string, string>; envKey: string }
    // The relaunch helper's hold, and an earlier build's: the launch stands,
    // and the host knows no environment of its agent from it. Kept last and
    // spelled so: scripts/check-protocol.mjs pins it against the Rust helper.
    | { kind: "hold" };
}

// [LAW:one-source-of-truth] A feeder's start telling the daemon to read the
// refusals again (src/daemon/feeder-refusals.ts): the start left its outcome
// in its place's file first, so this carries nothing, and tellings that
// arrive out of order read the same files.
export interface FeederStartRequest {
  v: number;
  kind: "feeder-start";
}

export type Request =
  | PaneEnrollment
  | FeederStartRequest
  | LaunchRequest
  | ReaderRenderRequest
  | SessionRenderRequest
  | SubscribeRequest
  | PointerRequest
  | ShutdownRequest
  | StatsRequest
  | ClickRequest
  | RecordingRequest
  | DebugRequest;

// [LAW:one-source-of-truth] The answer a launch's connection is given once
// the daemon holds the launch.
export const LAUNCH_HELD = { ok: true, launch: "held" } as const;

// [LAW:types-are-the-program] What became of a Claude Code instance's
// observation (src/daemon/claude-instances.ts), told over HTTP to its plugin:
// taken as its newest; the same one again (a renewed claim, or a duplicate);
// late, below the newest; from a copy of the plugin a reload replaced; or a
// claim a newer observation of its instance replaced.
export type Observed = "taken" | "again" | "late" | "retired" | "superseded";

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
  // A launch the daemon holds, said once as its connection stands; nothing
  // more is said until the connection closes.
  | typeof LAUNCH_HELD
  | { ok: true; observed: Observed }
  // [LAW:types-are-the-program] DebugSnapshot is itself a discriminated union
  // on `what`, so the response type carries the requested kind through to the
  // client. A `{ ok: true; debug: { what: "vars"; vars: [...] } }` shape is
  // self-describing — the client doesn't need to remember which `what` it sent.
  | { ok: true; debug: DebugSnapshot }
  // [LAW:types-are-the-program] `daemonV` is the daemon's own
  // PROTOCOL_VERSION, echoed on every error response so the client can render
  // a meaningful diagnostic on VERSION_MISMATCH without parsing the human
  // message.
  // A TIMEOUT also carries `request`, the request's id: a TIMEOUT abandons
  // the reply, not the work, and the id is how its reader finds what the
  // request became. A render's or a click's event records the id where its
  // outcome is told, and so does the `recording` line of a command read after
  // its TIMEOUT. A request of another kind records it nowhere, and one whose
  // frame never arrived writes nothing. The kinds held once read, a click and
  // a recording command (`BACKSTOP_BOUNDS_READ` in request-deadline.ts), are
  // the exception to abandoning the reply and not the work: the daemon's
  // TIMEOUT to one means the request was not carried out.
  | {
      ok: false;
      error: string;
      code: Exclude<ErrorCode, "TIMEOUT">;
      daemonV: number;
    }
  | {
      ok: false;
      error: string;
      code: "TIMEOUT";
      daemonV: number;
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

// [LAW:no-defensive-null-guards] exception: trust boundary. A hint whose fields are anything but a known kind, an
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
