// [LAW:verifiable-goals] The program a launch window runs, run as tmux runs
// it: in the server's environment, with tmux's TMUX, TMUX_PANE and TERM for
// the new pane. The launch gets the session's environment alone, less every variable
// that places the clicked session, in the project.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { windowProgram } from "../../../src/daemon/agent-window";
import { FRESH_AGENT_UNSET } from "../../../src/daemon/fresh-agent";
import { startableAgentOf } from "../../../src/agents/registry";

const PROJECT = "/work/app";
// What the tmux server carries, which no session gave.
const SERVER_ENV = {
  PATH: "/usr/bin:/bin",
  CLAUDECODE: "1",
  CLAUDE_CONFIG_DIR: "/server-shell/.claude",
  TMUX: "/fixture/tmux.sock,1,0",
  TMUX_PANE: "%9",
  TERM: "tmux-256color",
};
// What the clicked session reported: the person's own variables, beside
// every variable that places the clicked session (what its agent leaves in
// what it spawns, the attach launcher's mark, its pane) and the client's
// shell's own directories.
const SESSION_ENV = {
  ...Object.fromEntries(FRESH_AGENT_UNSET.map((name) => [name, "placed"])),
  PATH: "/usr/bin:/bin",
  CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
  TMUX: "/fixture/tmux.sock,1,0",
  TMUX_PANE: "%7",
  // A relayed session reports its feeder's terminal, or none.
  TERM: "xterm-kitty",
  PWD: "/home/me/elsewhere",
  OLDPWD: "/home/me",
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-window-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test("the launch runs in the session's environment alone, in the project", () => {
  // A `cc-candybar` that records what it was given and fails.
  const command = path.join(dir, "cc-candybar");
  const ranFile = path.join(dir, "ran.json");
  fs.writeFileSync(
    command,
    `#!${process.execPath}\n` +
      `require("fs").writeFileSync(${JSON.stringify(ranFile)}, JSON.stringify({ env: process.env, args: process.argv.slice(2) }));\n` +
      "process.exit(3);\n",
    { mode: 0o755 },
  );
  const [program, ...args] = windowProgram(SESSION_ENV, {
    command,
    agent: startableAgentOf("claude-code")!.id,
    dir: PROJECT,
  });
  const ran = spawnSync(program!, args, {
    env: SERVER_ENV,
    cwd: dir,
    timeout: 10_000,
  });
  const launch = JSON.parse(fs.readFileSync(ranFile, "utf8")) as {
    env: Record<string, string>;
    args: string[];
  };
  // macOS gives every process it starts its text encoding.
  const { __CF_USER_TEXT_ENCODING, ...env } = launch.env;
  expect(env).toEqual({
    PATH: "/usr/bin:/bin",
    CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
    PWD: PROJECT,
    TMUX: "/fixture/tmux.sock,1,0",
    TMUX_PANE: "%9",
    TERM: "tmux-256color",
  });
  expect(launch.args).toEqual(["launch", "claude-code", PROJECT]);
  expect(ran.status).toBe(3);
});
