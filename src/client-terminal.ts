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
// open one, and its extent is unknown. [LAW:no-silent-failure] An absent
// extent is the wire's "could not determine" (protocol.ts), which the daemon
// carries as such, so a terminal that cannot be opened or read for any reason
// is unknown, never a failed tick: the Rust client answers the same.
function controllingTerminal(): TerminalExtent {
  try {
    const stream = new tty.WriteStream(
      fs.openSync("/dev/tty", fs.constants.O_WRONLY | fs.constants.O_NOCTTY),
    );
    try {
      const [columns, rows] = stream.getWindowSize();
      return { columns, rows };
    } finally {
      stream.destroy();
    }
  } catch {
    return {};
  }
}
