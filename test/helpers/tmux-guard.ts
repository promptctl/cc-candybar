// A tmux invocation on a pane's server, read back from the argv the runner
// launched (src/proc/tmux.ts): one `if-shell` on the server's pid around the
// commands. Fakes that answer by command read the commands, and a test of who
// is addressed reads the server.

export interface TmuxCall {
  readonly socket: string;
  readonly server: number;
  // The commands, each its name and words.
  readonly commands: readonly (readonly string[])[];
}

const GUARD = /^#\{==:#\{pid\},(\d+)\}$/;
const WORDS = /'((?:[^']|'\\'')*)'|;/g;

export function tmuxCall(argv: readonly string[]): TmuxCall {
  const [flag, socket, ifShell, f, condition, spelled, miss] = argv;
  const server = GUARD.exec(condition ?? "")?.[1];
  if (
    flag !== "-S" ||
    socket === undefined ||
    ifShell !== "if-shell" ||
    f !== "-F" ||
    server === undefined ||
    spelled === undefined ||
    miss !== "ccb-server-replaced" ||
    argv.length !== 7
  )
    throw new Error(`not a tmux invocation on a server: ${argv.join(" ")}`);
  const commands: string[][] = [[]];
  let end = 0;
  for (const match of spelled.matchAll(WORDS)) {
    if (match.index !== (end ? end + 1 : 0) || (end && spelled[end] !== " "))
      throw Error("unexpected text in guarded tmux command: " + spelled);
    end = match.index + match[0].length;
    const word = match[1];
    if (word === undefined) commands.push([]);
    else commands.at(-1)!.push(word.replaceAll("'\\''", "'"));
  }
  if (end !== spelled.length || commands.some((command) => !command.length))
    throw Error("incomplete guarded tmux command: " + spelled);
  return { socket, server: Number(server), commands };
}
