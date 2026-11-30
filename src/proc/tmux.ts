// One tmux invocation against a session's recorded server.
//
// [LAW:one-source-of-truth] The slash edge, pane renderer and tmux
// segment's session lookup all address the pane a client reported
// (src/tmux-hint.ts); this is the one place that spells `tmux -S <socket>`,
// its timeout, how a failure reads, and that a pane is addressed only on the
// server its hint names.

import {
  failureText,
  launcherIn,
  OWNER_CONTEXT,
  type LaunchContext,
  type ContextualLauncher,
  type LaunchCategory,
  type LaunchOpts,
  type LaunchResult,
  type Launcher,
} from "./launcher.js";
import { SERVER_REPLACED, type TmuxHint } from "../tmux-hint.js";

// The host's named hook slots are internal. Window observers can distinguish
// their installation and retirement from a user changing a geometry hook.
export const serverObserverHookPrefix = "ccb_observer_";

// `rate-limited`: launch.ts refused to spawn, so tmux never ran — a fact about
// the caller's cadence, not about tmux.
export type TmuxRun =
  | { readonly kind: "ok"; readonly stdout: string }
  | { readonly kind: "rate-limited"; readonly reason: string }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly serverGone?: true;
    };

// One tmux command: its name, then its words.
export type Command = readonly string[];

// [LAW:single-enforcer] A pane is only ever addressed on the server its hint
// names. tmux numbers panes afresh in every server, and a server can be
// replaced at the same socket, so `-t %0` alone can be another server's pane.
// Every invocation that names a pane therefore goes in as ONE `if-shell` whose
// condition is that server's pid: tmux decides it on the queue that then runs
// the commands, so nothing lands on a server that replaced the one named.
// The branch not taken is a command tmux does not know, so a miss exits
// non-zero with a message of its own. A marker echoed on stdout would be
// indistinguishable from an answer that spells it, such as a session's name.
const GUARD_MISS = "ccb-server-replaced";
const guardMissed = (stderr: string): boolean =>
  stderr.trim() === `unknown command: ${GUARD_MISS}`;

// The commands as tmux's own parser reads them: every word quoted, so a word
// ending in `;` stays a word, and a `;` between commands separates them.
const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;
const spelled = (commands: readonly Command[]): string =>
  commands.map((command) => command.map(quoted).join(" ")).join(" ; ");

const onServer = (
  server: number,
  commands: readonly Command[],
): readonly string[] => [
  "if-shell",
  "-F",
  `#{==:#{pid},${server}}`,
  spelled(commands),
  GUARD_MISS,
];

function invocation(
  socket: string,
  args: readonly string[],
  category: LaunchCategory,
  stdinInput?: string,
  signal?: AbortSignal,
): Omit<LaunchOpts, keyof LaunchContext> {
  return {
    bin: "tmux",
    args: ["-S", socket, ...args],
    timeoutMs: 2000,
    category,
    stdinInput,
    ...(signal && { signal }),
  };
}

// Only tmux reporting this exact socket absent proves that its panes and
// hooks are gone. Spawn errors and permission failures need recovery.
export const saysServerGone = (stderr: string, socket: string): boolean =>
  [
    `no server running on ${socket}`,
    `error connecting to ${socket} (No such file or directory)`,
    `error connecting to ${socket} (Connection refused)`,
  ].includes(stderr.trim());

// `serverGone`: the server this call addresses is not at the socket, because
// none runs there or, for a call that names one, another does.
function tmuxRun(
  result: LaunchResult,
  name: string | undefined,
  socket: string,
  named: boolean,
): TmuxRun {
  if (result.ok) return { kind: "ok", stdout: result.stdout };
  if (result.reason === "rate-limited") {
    return { kind: "rate-limited", reason: failureText(result) };
  }
  const replaced =
    named && result.reason === "non-zero" && guardMissed(result.stderr);
  const serverGone =
    replaced ||
    (result.reason === "non-zero" && saysServerGone(result.stderr, socket));
  return {
    kind: "failed",
    ...(serverGone && { serverGone: true }),
    reason: `tmux ${name} failed (${replaced ? SERVER_REPLACED : failureText(result)})`,
  };
}

// [LAW:single-enforcer] What a tmux pane runs starts in the server's
// environment, which need not find tmux where this process does, so a pane
// that calls tmux back names the executable this process resolved.
export async function tmuxExecutable(
  launcher: Pick<Launcher, "launch">,
  category: LaunchCategory,
): Promise<string> {
  const which = await launcher.launch({
    ...OWNER_CONTEXT,
    bin: "/bin/sh",
    args: ["-c", "command -v tmux"],
    category,
    timeoutMs: 2000,
  });
  const binary = which.stdout.trim();
  if (!which.ok || !binary.startsWith("/") || binary.includes("\n"))
    throw new Error("cannot resolve the tmux executable");
  return binary;
}

export interface TmuxCallOptions {
  readonly stdin?: string;
  readonly signal?: AbortSignal;
}

// One tmux invocation on a pane's server, off the loop.
export async function runTmuxAsync(
  launcher: Pick<Launcher, "launch">,
  on: Pick<TmuxHint, "socket" | "server">,
  category: LaunchCategory,
  commands: readonly Command[],
  options: TmuxCallOptions = {},
): Promise<TmuxRun> {
  return runTmuxIn(
    launcherIn(launcher, OWNER_CONTEXT),
    on,
    category,
    commands,
    options,
  );
}

export async function runTmuxIn(
  launcher: ContextualLauncher,
  on: Pick<TmuxHint, "socket" | "server">,
  category: LaunchCategory,
  commands: readonly Command[],
  { stdin, signal }: TmuxCallOptions = {},
): Promise<TmuxRun> {
  return tmuxRun(
    await launcher.launch(
      invocation(
        on.socket,
        onServer(on.server, commands),
        category,
        stdin,
        signal,
      ),
    ),
    commands[0]?.[0],
    on.socket,
    true,
  );
}

// [LAW:single-enforcer] An invocation that acts on whichever server runs at a
// socket: reading which that is, and the migration of what an earlier
// server's settings left. It takes tmux's own argv, `;` and all. Nothing that
// holds a pane's hint comes here (test/module-ownership-lint.test.ts).
export async function runTmuxAtSocket(
  launcher: Pick<Launcher, "launch">,
  socket: string,
  category: LaunchCategory,
  args: readonly string[],
  stdinInput?: string,
): Promise<TmuxRun> {
  return tmuxRun(
    await launcherIn(launcher, OWNER_CONTEXT).launch(
      invocation(socket, args, category, stdinInput),
    ),
    args[0],
    socket,
    false,
  );
}
