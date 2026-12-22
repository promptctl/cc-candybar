// One tmux invocation against a session's recorded server.
//
// [LAW:one-source-of-truth] The slash edge and pane renderer address
// the pane a client reported
// (src/tmux-hint.ts); this is the one place that spells `tmux -S <socket>` for
// a call that answers, its timeout, how a failure reads, and that a pane is
// addressed only on the server its hint names. The observer's control client is
// a process held open, not a call, and launches itself.

import {
  span,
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
import { singleQuoted } from "../shell-word.js";
import { SERVER_REPLACED, type TmuxHint } from "../tmux-hint.js";

// How long one tmux command, or finding tmux on PATH, may take.
export const TMUX_BOUND = span(2000);

// `rate-limited`: launch.ts refused to spawn, so tmux never ran — a fact about
// the caller's cadence, not about tmux. `gone`: the server this call addresses
// is not at the socket, because none runs there (`absent`) or another does
// (`replaced`); every other failure is `failed`.
export type TmuxRun =
  | { readonly kind: "ok"; readonly stdout: string }
  | { readonly kind: "rate-limited"; readonly reason: string }
  | {
      readonly kind: "gone";
      readonly why: "absent" | "replaced";
      readonly reason: string;
    }
  | { readonly kind: "failed"; readonly reason: string };

// [LAW:types-are-the-program] One tmux command: its name, then its words. A
// call runs at least one, so an empty list never reaches tmux, which would
// start a session for a bare `tmux -S <socket>`.
export type Command = readonly [string, ...string[]];
export type Commands = readonly [Command, ...Command[]];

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

// The commands as tmux's own parser reads them, on a command line or a control
// client's input: every word quoted, so a word ending in `;` stays a word, and
// a `;` between commands separates them.
export const spelled = (commands: Commands): string =>
  commands.map((command) => command.map(singleQuoted).join(" ")).join(" ; ");

// The commands as tmux reads them in argv, where an argument ending in `;`
// ends a command (measured, tmux 3.6a), `\;` is a `;` it keeps, and a lone `;`
// argument separates commands.
const kept = (word: string): string =>
  word.endsWith(";") ? `${word.slice(0, -1)}\\;` : word;
export const argvOf = (commands: readonly Command[]): string[] =>
  commands.flatMap((command, i) => [
    ...(i === 0 ? [] : [";"]),
    ...command.map(kept),
  ]);

const onServer = (server: number, commands: Commands): readonly string[] => [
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
): Omit<LaunchOpts, keyof LaunchContext> {
  return {
    bin: "tmux",
    args: ["-S", socket, ...args],
    timeoutMs: TMUX_BOUND,
    category,
    stdinInput,
  };
}

// [LAW:single-enforcer] Only tmux refusing with this exact socket reported
// absent proves that its panes are gone. Spawn errors and permission failures
// need recovery. Every tmux the daemon runs is judged here: a call, and the
// observer's control client as it ends.
export const saysServerAbsent = (
  result: LaunchResult,
  socket: string,
): boolean =>
  !result.ok &&
  result.reason === "non-zero" &&
  [
    `no server running on ${socket}`,
    `error connecting to ${socket} (No such file or directory)`,
    `error connecting to ${socket} (Connection refused)`,
  ].includes(result.stderr.trim());

function tmuxRun(
  result: LaunchResult,
  name: string | undefined,
  socket: string,
): TmuxRun {
  if (result.ok) return { kind: "ok", stdout: result.stdout };
  if (result.reason === "rate-limited") {
    return { kind: "rate-limited", reason: failureText(result) };
  }
  const replaced = result.reason === "non-zero" && guardMissed(result.stderr);
  const reason = `tmux ${name} failed (${replaced ? SERVER_REPLACED : failureText(result)})`;
  if (replaced) return { kind: "gone", why: "replaced", reason };
  return saysServerAbsent(result, socket)
    ? { kind: "gone", why: "absent", reason }
    : { kind: "failed", reason };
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
    timeoutMs: TMUX_BOUND,
  });
  const binary = which.stdout.trim();
  if (!which.ok || !binary.startsWith("/") || binary.includes("\n"))
    throw new Error("cannot resolve the tmux executable");
  return binary;
}

// One tmux invocation on a pane's server, off the loop.
export async function runTmuxAsync(
  launcher: Pick<Launcher, "launch">,
  on: Pick<TmuxHint, "socket" | "server">,
  category: LaunchCategory,
  commands: Commands,
  stdin?: string,
): Promise<TmuxRun> {
  return runTmuxIn(
    launcherIn(launcher, OWNER_CONTEXT),
    on,
    category,
    commands,
    stdin,
  );
}

export async function runTmuxIn(
  launcher: ContextualLauncher,
  on: Pick<TmuxHint, "socket" | "server">,
  category: LaunchCategory,
  commands: Commands,
  stdin?: string,
): Promise<TmuxRun> {
  return tmuxRun(
    await launcher.launch(
      invocation(on.socket, onServer(on.server, commands), category, stdin),
    ),
    // [LAW:no-silent-failure] tmux says why an invocation failed, not which of
    // its commands did, so a failure names every command it ran.
    commands.map(([name]) => name).join("; "),
    on.socket,
  );
}

// [LAW:single-enforcer] An invocation that acts on whichever server runs at a
// socket: reading which that is. It takes tmux's own argv, `;` and all. Nothing that
// holds a pane's hint comes here (test/integration/module-ownership-lint.test.ts).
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
  );
}
