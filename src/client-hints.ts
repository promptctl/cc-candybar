// [LAW:single-enforcer] The one derivation of a session's hints from the
// environment its client reported. Terminal dimensions are observed on the
// client too, because the host has no access to its tty.

import type { Host } from "./host";
import type { UserHome } from "./utils/user-path";
import type { ClientHints } from "./daemon/foundations/protocol";
import { detectAttachPid } from "./attach-hint";
import { detectClaudeConfigDir } from "./claude-settings";
import { detectConfigEnv } from "./config-hint";
import { detectTermExtent } from "./term-extent";
import { detectTerminalEnv } from "./terminal-hint";
import { readTmux } from "./tmux-hint";

// The env vars an SSH login shell inherits from sshd. Any one of them present
// and non-empty means this session arrived over the network.
//
// All three are checked, not just SSH_CONNECTION: SSH_CLIENT is what older
// sshd builds (and the user's git-taculous zsh theme) key on, and SSH_TTY is
// the one that survives some `sudo` env_keep policies. Extra names can only
// widen recall of a fact that is otherwise reported as a plain `false`.
export const SSH_ENV_VARS = [
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
] as const;

export function terminalObservation(
  env: Readonly<NodeJS.ProcessEnv>,
  tty: { readonly columns?: number; readonly rows?: number },
): Pick<ClientHints, "termCols" | "termRows"> {
  return {
    termCols: detectTermExtent(env.COLUMNS, tty.columns),
    termRows: detectTermExtent(env.LINES, tty.rows),
  };
}

// Every hint a session's environment holds. The terminal extents here are the
// reported COLUMNS and LINES, which a request's own observation of its tty
// overrides.
export function environmentHints(
  host: Pick<Host, "env"> & { readonly home: UserHome },
  cwd: string,
): Omit<ClientHints, "parentPid" | "client"> {
  const { env } = host;
  return {
    ...terminalObservation(env, {}),
    // Stamped here and nowhere else: the environment is the only place a
    // session's tmux server is named.
    tmux: readTmux(env),
    // [LAW:dataflow-not-control-flow] A fold over the vocabulary — adding a
    // name is a data edit. TOTAL, unlike the extents: "no SSH var set" is the
    // affirmative answer "local".
    ssh: SSH_ENV_VARS.some((name) => (env[name] ?? "") !== ""),
    // Conditional like termCols: absent IS "no override", so the daemon
    // resolves the precedence chain.
    configEnv: detectConfigEnv(host, cwd),
    // Conditional too: absent is the default directory. The daemon reads
    // settings.json from THIS session's Claude Code directory.
    claudeConfigDir: detectClaudeConfigDir(env, cwd),
    // Total: always an object, a variable the environment does not set left
    // out. They name the terminal that draws the bar (src/terminal-hint.ts).
    terminalEnv: detectTerminalEnv(env),
    // Conditional: absent is a Claude Code no attach launcher started.
    attachPid: detectAttachPid(env),
  };
}
