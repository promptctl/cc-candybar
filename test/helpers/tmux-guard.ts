// A tmux invocation on a pane's server, read back from the argv the runner
// launched (src/proc/tmux.ts): one `if-shell` on the server's pid around the
// commands. Fakes that answer by command read the commands, and a test of who
// is addressed reads the server.

export interface TmuxCall {
  readonly socket: string;
  readonly server: number;
  // The commands, each its name and words.
  readonly commands: readonly (readonly string[])[];
  // The same commands as one argv with `;` between them, the way the runner's
  // callers spell them.
  readonly flat: readonly string[];
}

const GUARD = /^#\{==:#\{pid\},(\d+)\}$/;
const WORDS = /'((?:[^']|'\\'')*)'|;/g;

export function tmuxCall(argv: readonly string[]): TmuxCall {
  const [flag, socket, ifShell, f, condition, spelled] = argv;
  const server = GUARD.exec(condition ?? "")?.[1];
  if (
    flag !== "-S" ||
    socket === undefined ||
    ifShell !== "if-shell" ||
    f !== "-F" ||
    server === undefined ||
    spelled === undefined
  )
    throw new Error(`not a tmux invocation on a server: ${argv.join(" ")}`);
  const commands: string[][] = [[]];
  for (const [, word] of spelled.matchAll(WORDS)) {
    if (word === undefined) commands.push([]);
    else commands.at(-1)!.push(word.replaceAll("'\\''", "'"));
  }
  return {
    socket,
    server: Number(server),
    commands,
    flat: [
      "-S",
      socket,
      ...commands.flatMap((command, i) => [...(i ? [";"] : []), ...command]),
    ],
  };
}
