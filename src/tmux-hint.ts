// The client's tmux probe — the facts about the tmux session Claude Code is
// running in, read from the client's own environment.
//
// [LAW:single-enforcer] Only the statusline CLIENT can observe these: Claude
// Code spawns it with Claude Code's exact environment, while the daemon is
// detached and one-per-user, its env answering for whichever shell spawned it.
// So the client reports and the daemon holds its newest request's — an act
// reads the session's pane from the request heard since the daemon started,
// never from the daemon's own env.
//
// [LAW:one-source-of-truth] This vocabulary is mirrored by the Rust client
// (rust-client/src/main.rs, TMUX_ENV) and diffed by scripts/check-protocol.mjs,
// which anchors on the declaration below — keep it a named const holding string
// literals, or repoint the CHECKS row in the same commit. Both runtimes must
// agree on what "in tmux" means or the native fast path and the node fallback
// would report the same session differently.
export const TMUX_ENV = {
  // `socket,server-pid,session-id` — the socket is the part before the first
  // comma, and it is what `tmux -S <socket>` needs to reach THIS server.
  socket: "TMUX",
  pane: "TMUX_PANE",
  // Claude Code's own switch: when this is truthy in ITS environment, it stops
  // re-encoding the statusline at 256 colours inside tmux (verified against the
  // 2.1.259 binary: `if (env.CLAUDE_CODE_TMUX_TRUECOLOR) return false`).
  truecolor: "CLAUDE_CODE_TMUX_TRUECOLOR",
} as const;

// [LAW:types-are-the-program] The facts, not a verdict. `truecolor` is the
// value Claude Code's truthiness test sees: a non-empty string, or `null` for
// unset-or-empty (both falsy to that test, so both mean "not told"). Whether
// the terminal can do RGB is not here — that is tmux's own verdict, queried
// by the daemon at click time from `socket` and `pane`.
//
// These three are what both runtimes' clients send a host older than the
// environment snapshot, which takes them as they are: the protocol check diffs
// this shape against the Rust object.
export interface TmuxClientFacts {
  readonly socket: string;
  readonly pane: string;
  readonly truecolor: string | null;
}

// A tmux hint a host holds names its server: the pid in `$TMUX`. tmux numbers
// panes afresh in every server, and a server can be replaced at the same
// socket, so a socket and a pane id alone can be another server's pane.
export interface TmuxHint extends TmuxClientFacts {
  readonly server: number;
}

// [LAW:one-source-of-truth] A pane identity is the triple of server socket,
// server pid and pane ID. Display capabilities can change without moving the
// pane.
export const paneKey = ({
  socket,
  server,
  pane,
}: Pick<TmuxHint, "socket" | "server" | "pane">): string =>
  JSON.stringify([socket, server, pane]);

// [LAW:one-source-of-truth] Whether a request's client reported its session in
// a tmux pane: a client too old to answer (absent) is read as not in tmux.
export const inTmux = (tmux: TmuxHint | null | undefined): boolean =>
  tmux !== null && tmux !== undefined;

// [LAW:one-source-of-truth] The one rule for a tmux server's pid, whatever
// carries it: a positive safe integer.
export const isServerPid = (pid: unknown): pid is number =>
  Number.isSafeInteger(pid) && (pid as number) > 0;

// What the host's view of a socket says about the server a hint names.
export type ServerSighting<V> =
  | { readonly kind: "unobserved" }
  | { readonly kind: "replaced" }
  | { readonly kind: "current"; readonly view: V };

// The reason, said wherever a lane ends or refuses for it.
export const SERVER_REPLACED = "tmux server was replaced";

// [LAW:single-enforcer] The one comparison of a hint's server with a view's:
// every lookup of a hint's pane in a view goes through it, so a pane id never
// answers for another server's pane.
export const sighting = <V extends { readonly serverPid: number }>(
  view: V | null | undefined,
  { server }: Pick<TmuxHint, "server">,
): ServerSighting<V> =>
  !view
    ? { kind: "unobserved" }
    : view.serverPid === server
      ? { kind: "current", view }
      : { kind: "replaced" };

// A hint's pane in what the host observed of a socket's tmux server. Another
// server at the socket is a pane that no longer exists, the same as a pane
// that closed: the pane id means nothing there.
export const paneIn = <P>(
  view: {
    readonly serverPid: number;
    readonly panes: ReadonlyMap<string, P>;
  },
  hint: Pick<TmuxHint, "server" | "pane">,
): P | undefined => {
  const seen = sighting(view, hint);
  return seen.kind === "current" ? seen.view.panes.get(hint.pane) : undefined;
};

// [LAW:types-are-the-program] The session's tmux as the host stamps it on a
// request's hints: a hint (in tmux, server named), `null` (outside tmux), the
// raw `$TMUX` that names no server, or absent (a client that has reported
// nothing). Absent and malformed are different facts with different advice.
export interface MalformedTmux {
  readonly malformed: string;
}
export type TmuxState = TmuxHint | null | MalformedTmux;

export const isMalformedTmux = (
  state: TmuxState | undefined,
): state is MalformedTmux =>
  state !== null && state !== undefined && "malformed" in state;

// The hint a state names, `null` when it names none: outside tmux, reported
// nothing, or malformed.
export const paneHint = (state: TmuxState | undefined): TmuxHint | null =>
  state === null || state === undefined || isMalformedTmux(state)
    ? null
    : state;

// [LAW:single-enforcer] The one wording for a `$TMUX` that names no server.
// It is the session's own environment, which reinstalling the client does not
// change.
export const malformedTmuxError = (tmux: string): string =>
  `tmux: $TMUX ${JSON.stringify(tmux)} does not name a tmux server (it should read socket,server-pid,session-id), so this session's tmux facts are not used`;

// The pane a session's client reported, or why it has none to act in: a slash
// line typed into it, a window following it.
export type SessionPane =
  | { readonly kind: "pane"; readonly hint: TmuxHint }
  | { readonly kind: "refused"; readonly reason: string };

// [LAW:parse-dont-validate] The one reading of what a session reported of its
// tmux. Whether the host's view still holds that pane is a second question,
// asked of the view by `sighting`.
export function tmuxPaneOf(tmux: TmuxState | undefined): SessionPane {
  if (tmux === undefined)
    return {
      kind: "refused",
      reason:
        "this session's statusline client has reported no tmux facts (it may predate this daemon) — rebuild or reinstall cc-candybar",
    };
  if (tmux === null)
    return {
      kind: "refused",
      reason:
        "this Claude Code is not running inside tmux — the bar can only act in a tmux pane",
    };
  // [LAW:no-silent-failure] A client that sent a `$TMUX` naming no server did
  // report; saying it predates the daemon would send the person to reinstall
  // what is not broken.
  if (isMalformedTmux(tmux))
    return { kind: "refused", reason: malformedTmuxError(tmux.malformed) };
  return { kind: "pane", hint: tmux };
}

const SERVER_PID_TEXT = /^[1-9]\d*$/;

// [LAW:single-enforcer] The one parse of a server pid's text, whichever hands
// it over: `$TMUX`'s second field, or a process argument by which the host
// tells a follower the server it was started for.
export const parseServerPid = (text: string): number | null => {
  const pid = SERVER_PID_TEXT.test(text) ? Number(text) : null;
  return isServerPid(pid) ? pid : null;
};

// What a client's environment holds of its tmux, split once: the pane's socket
// and server text come from the one split of `$TMUX`. In tmux iff both TMUX and
// TMUX_PANE are non-empty — TMUX alone leaks into shells that were merely
// started from a tmux pane and have since detached.
function tmuxParts(env: Readonly<Record<string, string | undefined>>) {
  const tmux = env[TMUX_ENV.socket] ?? "";
  const pane = env[TMUX_ENV.pane] ?? "";
  if (tmux === "" || pane === "") return null;
  const [socket = "", serverText = ""] = tmux.split(",");
  const truecolor = env[TMUX_ENV.truecolor] ?? "";
  return {
    tmux,
    socket,
    serverText,
    pane,
    truecolor: truecolor === "" ? null : truecolor,
  };
}

// [LAW:parse-dont-validate] The one place a session's `$TMUX` is taken apart
// for its server. What it returns is the state the host stamps on the
// session's hints: nothing downstream parses the environment again, and no
// client sends a server on the wire.
// [LAW:dataflow-not-control-flow] TOTAL over the client's environment: "not in
// tmux" is the affirmative answer `null`, never a failure to determine.
export function readTmux(
  env: Readonly<Record<string, string | undefined>>,
): TmuxState {
  const parts = tmuxParts(env);
  if (parts === null) return null;
  const { tmux, socket, serverText, pane, truecolor } = parts;
  const server = parseServerPid(serverText);
  return socket === "" || server === null
    ? { malformed: tmux }
    : { socket, pane, truecolor, server };
}

// The environment that reads back, through `readTmux`, as `hint`: what a test
// or a tool puts on a request to be in a tmux pane the way a client is.
export const tmuxEnvOf = (hint: TmuxHint): Record<string, string> => ({
  [TMUX_ENV.socket]: `${hint.socket},${hint.server},0`,
  [TMUX_ENV.pane]: hint.pane,
  ...(hint.truecolor !== null && { [TMUX_ENV.truecolor]: hint.truecolor }),
});

// The facts alone, `null` when not in tmux: what a client sends a host older
// than the environment snapshot, and what the Rust client's own `tmux_hint`
// builds. A host built for the snapshot reads the environment with `readTmux`
// and takes nothing the client sends of tmux.
// In tmux iff both TMUX and TMUX_PANE are non-empty — TMUX alone leaks into
// shells that were merely started from a tmux pane and have since detached.
export function detectTmuxHint(
  env: Readonly<Record<string, string | undefined>>,
): TmuxClientFacts | null {
  const parts = tmuxParts(env);
  return (
    parts && {
      socket: parts.socket,
      pane: parts.pane,
      truecolor: parts.truecolor,
    }
  );
}
