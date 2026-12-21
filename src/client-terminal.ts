// [LAW:effects-at-boundaries] The client's terminal, as the clients read it
// on each tick: stderr when it is a terminal (Claude Code runs its statusline
// command with stderr on its own terminal), else the process's controlling
// terminal. An agent that runs the command with every stream on a pipe
// (Antigravity CLI) still runs it in its terminal's session, so that terminal
// is the agent's. Mirrors the Rust client's detect_term_extents.
//
// Node reads a terminal's size only through a tty stream, which keeps a
// descriptor open until the process exits however it is closed. So only a
// client that reads its terminal once and exits may read the controlling
// terminal here; a long-lived client would leak one on every tick.

import fs from "node:fs";
import tty from "node:tty";

export interface TerminalExtent {
  readonly columns?: number;
  readonly rows?: number;
}

export function clientTerminal(stderr: NodeJS.WriteStream): TerminalExtent {
  return stderr.isTTY ? stderr : controllingTerminal();
}

// A process with no controlling terminal (a feeder started detached) cannot
// open one, and its extent is unknown: the daemon reads an absent extent as
// "could not determine", never as a size.
function controllingTerminal(): TerminalExtent {
  let fd: number;
  try {
    fd = fs.openSync("/dev/tty", fs.constants.O_WRONLY | fs.constants.O_NOCTTY);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENXIO") return {};
    throw error;
  }
  const stream = new tty.WriteStream(fd);
  try {
    const [columns, rows] = stream.getWindowSize();
    return { columns, rows };
  } finally {
    stream.destroy();
  }
}
