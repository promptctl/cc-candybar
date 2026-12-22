// [LAW:one-source-of-truth] What a Claude Code instance says of itself to the
// cc-candybar host, as one type: the plugin's hooks module builds it and the
// host parses into it, so neither side can spell the wire differently.
// This file imports nothing: the hooks module runs with no Node, and the host
// and its tests import it by path.

// Where the hooks module posts, over the daemon's unix socket.
export const OBSERVATION_PATH = "/claude/observation";

// [LAW:one-source-of-truth] The socket a hooks module reaches. It cannot learn
// its UID, which names the default socket, so the host serving the default
// socket keeps a link to it under each session's HOME. A session that names
// its daemon's socket in CC_CANDYBAR_SOCKET, as its statusline client reads
// it, reaches that one directly.
export const SOCKET_LINK_UNDER_HOME = ".cc-candybar/socket";
export const socketOf = (env: {
  readonly socket: string | undefined;
  readonly home: string | undefined;
}): string | null =>
  env.socket || (env.home ? `${env.home}/${SOCKET_LINK_UNDER_HOME}` : null);

// Whether the terminal window this instance draws in has keyboard focus, as
// far as the instance can tell. Claude Code reports `true` where the terminal
// reports nothing, so `true` is `focused` only once the instance has seen a
// `false`; until then, and while the person has collapsed the band the
// observer draws in, it is `unknown`.
export const FOCUSES = ["unknown", "focused", "blurred"] as const;
export type Focus = (typeof FOCUSES)[number];

// [LAW:types-are-the-program] An instance is present, with its focus and the
// conversation it shows (null before Claude Code has named one), or it has
// ended (exit, logout, a signal Claude Code saw).
export type Said =
  | {
      readonly kind: "present";
      readonly focus: Focus;
      readonly conversation: string | null;
    }
  | { readonly kind: "ended" };

// One send, whole. `pid` is the Claude Code process. `copy` names the loaded
// copy of the hooks module (a reload makes a new one), and `seq` orders that
// copy's sends: a send at the seq already taken is the same observation again
// (a renewed claim), and one below it is late.
export interface Observation {
  readonly pid: number;
  readonly copy: string;
  readonly seq: number;
  readonly said: Said;
}

// [LAW:single-enforcer] A focused instance's send is its claim on focus, and
// the host holds its request open: the request's end is how the host learns
// the instance has gone (exit, kill, reload). Claude Code aborts any fetch at
// 30 s, so the instance issues the next claim before that, and the host ends
// the one it replaces.
export const claims = (said: Said): boolean =>
  said.kind === "present" && said.focus === "focused";

// How long a claim is held before the instance renews it: under Claude Code's
// 30 s abort, with room for a busy loop.
export const CLAIM_RENEW_MS = 20_000;
