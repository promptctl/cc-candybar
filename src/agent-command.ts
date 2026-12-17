import { overlaid } from "./proc/launcher.js";
import { shellWord } from "./shell-word.js";

// What starts a coding agent: the directory it starts in, its variables —
// each set for it alone, or unset (null) so a process started from it never
// inherits the value of whatever started it — the program (its name on PATH,
// or a path) and its arguments.
export interface AgentCommand {
  readonly dir: string;
  readonly env: ReadonlyArray<readonly [name: string, value: string | null]>;
  readonly program: string;
  readonly args: readonly string[];
}

// [LAW:one-source-of-truth] The one spelling of an agent command as a shell
// line — the resume command the bar copies and the attach launcher line
// `--help` prints: `cd <dir> && NAME=value … <program> <args>`. Each variable
// is set on the command, never exported, so the shell keeps none of them for
// the next line. A variable the command unsets is left to the shell: no
// spelling every shell reads unsets one for a single command and still
// resolves the program through the shell, and a person's `claude` is often
// an alias or a function that `env -u … claude` would skip.
export function shellCommandLine(command: AgentCommand): string {
  const set = command.env.flatMap(([name, value]) =>
    value === null ? [] : [`${name}=${shellWord(value)}`],
  );
  const words = [...set, ...[command.program, ...command.args].map(shellWord)];
  return `cd ${shellWord(command.dir)} && ${words.join(" ")}`;
}

// The environment a command runs in over the one it is started from: each
// variable the command sets, set, and each it unsets, gone.
// [LAW:single-enforcer] Applied by the launcher's one overlay rule.
export function environmentOf(
  command: Pick<AgentCommand, "env">,
  base: Readonly<Record<string, string>>,
): Record<string, string> {
  return overlaid(base, command.env);
}
