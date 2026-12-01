// A test-owned tmux server with one session and a private socket.

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { saysServerGone } from "../../src/proc/tmux";
import type { ReportedHints } from "./daemon-e2e";
import { atTestEnd, eventually } from "./test-end";

export interface TmuxServer {
  readonly socket: string;
  // The server's pid, the second field of the `$TMUX` its clients carry.
  readonly server: number;
  // The session's one pane, until a test splits it.
  readonly pane: string;
  run(...args: string[]): string;
  // Ends the server, whatever sessions a test added to it, and settles once
  // tmux says no server runs at the socket. A server already gone is the one
  // other answer.
  kill(): Promise<void>;
  // A new server at the same socket, once kill() ended the one before. The
  // socket is what the test owns, so its end ends whichever server runs there.
  start(): void;
}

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
  const run = (...args: string[]): string => {
    const ran = spawnSync("tmux", ["-S", socket, ...args], {
      encoding: "utf8",
    });
    // [LAW:no-silent-failure] A machine without tmux fails here by name.
    if (ran.error) throw ran.error;
    if (ran.status !== 0) throw new Error(`tmux ${args[0]}: ${ran.stderr}`);
    return ran.stdout;
  };
  // tmux answers kill-server before the server has ended: until its last
  // client goes, the server keeps its socket and drops every connection it
  // accepts, so a start then reads "server exited unexpectedly".
  const ask = () => {
    const ran = spawnSync("tmux", ["-S", socket, "kill-server"], {
      encoding: "utf8",
    });
    if (ran.error) throw ran.error;
    // [LAW:no-silent-failure] Only a server tmux names as gone is ended
    // already; anything else that refused the kill fails by name.
    if (ran.status !== 0 && !saysServerGone(ran.stderr, socket))
      throw new Error(`tmux kill-server: ${ran.stderr}`);
  };
  let said = "";
  const gone = () => {
    const ran = spawnSync("tmux", ["-S", socket, "list-sessions"], {
      encoding: "utf8",
    });
    if (ran.error) throw ran.error;
    said = ran.stderr.trim();
    return saysServerGone(said, socket);
  };
  // [LAW:no-ambient-temporal-coupling] A kill is done when tmux says the
  // server is, so a start after it begins a new server.
  const kill = async () => {
    ask();
    await eventually(
      gone,
      () => `the tmux server at ${socket} to end; tmux last said: ${said}`,
    );
  };
  const config = path.join(dir, "tmux.conf");
  writeFileSync(config, CONFIG);
  // [LAW:single-enforcer] The server's test ends it, before the directory its
  // socket is in goes: an absent socket reads as a server already gone.
  // Nothing starts at the socket after its test, so its end only asks.
  atTestEnd(`the tmux server at ${socket}`, ask);
  const start = () => {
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
  };
  start();
  return {
    socket,
    server: Number(run("display-message", "-p", "-t", "bar", "#{pid}").trim()),
    pane: run("list-panes", "-t", "bar", "-F", "#{pane_id}").trim(),
    run,
    kill,
    start,
  };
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
