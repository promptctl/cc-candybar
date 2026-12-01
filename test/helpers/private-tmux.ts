// A test-owned tmux server with one session and a private socket.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { saysServerEnding, saysServerGone } from "../../src/proc/tmux";
import type { ReportedHints } from "./daemon-e2e";
import { atTestEnd, eventually } from "./test-end";

// One server's life at the test's socket.
export interface TmuxServer {
  readonly socket: string;
  // This server's pid, the second field of the `$TMUX` its clients carry.
  readonly server: number;
  // This server's one pane, until a test splits it.
  readonly pane: string;
  // A tmux command, run against whichever server answers at the socket.
  run(...args: string[]): string;
  // What tmux says of the socket now.
  state(): TmuxState;
  // Ends the server, whatever sessions a test added to it, and settles once
  // tmux says no server runs at the socket.
  kill(): Promise<EndedTmux>;
}

// [LAW:types-are-the-program] A socket no server runs at, the one state a
// new server can start in, so only a settled kill can start the next one.
export interface EndedTmux {
  start(): TmuxServer;
}

// [LAW:parse-dont-validate] tmux's answer at the socket: a server answered,
// a server told to end is still waiting for its last client to go, or no
// server runs there. Any other answer fails by name.
export type TmuxState = "answered" | "ending" | "gone";

// tmux takes its shell from the environment of whoever starts the server, and
// starts a session's pane as that shell's login, so a pane left to its default
// runs the user's own startup files. The config names the shell, and the pane
// runs `cat`, which waits on the pane and does nothing.
const CONFIG = [
  "set -g default-shell /bin/sh",
  'set -g default-command "exec cat"',
  "",
].join("\n");

export function tmuxServer(
  dir: string,
  size: { readonly cols: number; readonly rows: number },
): TmuxServer {
  const socket = path.join(dir, "tmux.sock");
  const tmux = (...args: string[]) => {
    const ran = spawnSync("tmux", ["-S", socket, ...args], {
      encoding: "utf8",
    });
    // [LAW:no-silent-failure] A machine without tmux fails here by name.
    if (ran.error) throw ran.error;
    return ran;
  };
  const run = (...args: string[]): string => {
    const ran = tmux(...args);
    if (ran.status !== 0) throw new Error(`tmux ${args[0]}: ${ran.stderr}`);
    return ran.stdout;
  };
  const answer = (...args: string[]): TmuxState => {
    const ran = tmux(...args);
    if (ran.status === 0) return "answered";
    if (saysServerGone(ran.stderr, socket)) return "gone";
    if (saysServerEnding(ran.stderr)) return "ending";
    throw new Error(`tmux ${args[0]}: ${ran.stderr}`);
  };
  const state = () => answer("list-sessions");
  // [LAW:no-ambient-temporal-coupling] A kill-server is answered before the
  // server has ended, so the end is done only when tmux says no server runs
  // at the socket. A kill aimed at a server already ending or gone is
  // already asked.
  const end = async () => {
    answer("kill-server");
    let last: TmuxState = "answered";
    await eventually(
      () => (last = state()) === "gone",
      () => `the tmux server at ${socket} to end; tmux says it is ${last}`,
    );
  };
  const config = path.join(dir, "tmux.conf");
  writeFileSync(config, CONFIG);
  // [LAW:single-enforcer] The test owns the socket, so its end ends
  // whichever server runs there, before the directory the socket is in goes.
  atTestEnd(`the tmux server at ${socket}`, end);
  const start = (): TmuxServer => {
    run(
      "-f",
      config,
      "new-session",
      "-d",
      "-s",
      "bar",
      "-x",
      String(size.cols),
      "-y",
      String(size.rows),
    );
    return {
      socket,
      server: Number(
        run("display-message", "-p", "-t", "bar", "#{pid}").trim(),
      ),
      pane: run("list-panes", "-t", "bar", "-F", "#{pane_id}").trim(),
      run,
      state,
      kill: async () => {
        await end();
        return { start };
      },
    };
  };
  return start();
}

export interface PrivateTmux extends TmuxServer {
  // A config from before the tmux status surface was retired.
  readonly config: string;
  // What a client in the session's one pane reports.
  readonly hints: ReportedHints;
  // The session's own options, as tmux shows them now.
  own(): string;
}

export function privateTmux(dir: string): PrivateTmux {
  const server = tmuxServer(dir, { cols: 120, rows: 40 });
  const config = path.join(dir, "tmux.json5");
  writeFileSync(
    config,
    `{ globals: { renderer: "tmux" }, segments: { mark: { template: 'a mark' } }, root: { h: ['mark'] } }`,
  );
  return {
    ...server,
    config,
    hints: {
      termCols: 120,
      termRows: 40,
      tmux: {
        socket: server.socket,
        server: server.server,
        pane: server.pane,
        truecolor: null,
      },
    },
    own: () => server.run("show-options", "-t", "bar"),
  };
}
