import { shellWord } from "./shell-word.js";

// What starts a coding agent: the directory it starts in, its variables —
// each set for it alone, or unset (null) so it never inherits the value of
// whatever shell or process runs the command — the program (its name on
// PATH, or a path) and its arguments.
export interface AgentCommand {
  readonly dir: string;
  readonly env: ReadonlyArray<readonly [name: string, value: string | null]>;
  readonly program: string;
  readonly args: readonly string[];
}

// [LAW:one-source-of-truth] The one spelling of an agent command as a shell
// line — the resume command the bar copies and the attach launcher line
// `--help` prints:
// `cd <dir> && env -u UNSET … NAME=value … <program> <args>`. Each variable
// is set or unset on the command, never exported, so the shell keeps none of
// them for the next line; `env` appears only when one is unset.
export function shellCommandLine(command: AgentCommand): string {
  const unset = command.env.flatMap(([name, value]) =>
    value === null ? ["-u", name] : [],
  );
  const set = command.env.flatMap(([name, value]) =>
    value === null ? [] : [`${name}=${shellWord(value)}`],
  );
  const words = [
    ...(unset.length === 0 ? [] : ["env", ...unset]),
    ...set,
    ...[command.program, ...command.args].map(shellWord),
  ];
  return `cd ${shellWord(command.dir)} && ${words.join(" ")}`;
}
