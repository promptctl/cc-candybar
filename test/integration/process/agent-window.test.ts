// [LAW:verifiable-goals] The program a launch window runs, run as tmux runs
// it: in the server's environment, with tmux's TMUX and TMUX_PANE for the new
// pane. The launch gets the session's environment alone, in the project, and
// starts only once the pane has kept itself for a failed launch.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { windowProgram } from "../../../src/daemon/agent-window";
import { startableAgentOf } from "../../../src/agents/registry";

const PROJECT = "/work/app";
// What the tmux server carries, which no session gave.
const SERVER_ENV = {
  PATH: "/usr/bin:/bin",
  CLAUDECODE: "1",
  CLAUDE_CONFIG_DIR: "/server-shell/.claude",
  TMUX: "/fixture/tmux.sock,1,0",
  TMUX_PANE: "%9",
};
// What the clicked session reported: the person's own variables, beside what
// places the clicked session and the client's shell's own directories.
const SESSION_ENV = {
  PATH: "/usr/bin:/bin",
  CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
  CLAUDECODE: "1",
  CLAUDE_PROJECT_DIR: PROJECT,
  TMUX: "/fixture/tmux.sock,1,0",
  TMUX_PANE: "%7",
  PWD: "/home/me/elsewhere",
  OLDPWD: "/home/me",
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-window-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// A `cc-candybar` that records what it was given and fails, and a tmux that
// records what it was asked and exits with `tmuxStatus`.
function window(tmuxStatus: number) {
  const command = path.join(dir, "cc-candybar");
  fs.writeFileSync(
    command,
    `#!${process.execPath}\n` +
      `require("fs").writeFileSync(${JSON.stringify(path.join(dir, "ran.json"))}, JSON.stringify({ env: process.env, args: process.argv.slice(2) }));\n` +
      "process.exit(3);\n",
    { mode: 0o755 },
  );
  const tmux = path.join(dir, "tmux");
  fs.writeFileSync(
    tmux,
    `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(path.join(dir, "tmux-asked"))}\nexit ${tmuxStatus}\n`,
    { mode: 0o755 },
  );
  const [program, ...args] = windowProgram(tmux, SESSION_ENV, {
    command,
    agent: startableAgentOf("claude-code")!.id,
    dir: PROJECT,
  });
  const ran = spawnSync(program!, args, {
    env: SERVER_ENV,
    cwd: dir,
    timeout: 10_000,
  });
  const ranFile = path.join(dir, "ran.json");
  return {
    status: ran.status,
    tmuxAsked: fs
      .readFileSync(path.join(dir, "tmux-asked"), "utf8")
      .trimEnd()
      .split("\n"),
    launch: fs.existsSync(ranFile)
      ? (JSON.parse(fs.readFileSync(ranFile, "utf8")) as {
          env: Record<string, string>;
          args: string[];
        })
      : null,
  };
}

test("the launch runs in the session's environment alone, in the project, once the pane keeps itself", () => {
  const ran = window(0);
  expect(ran.tmuxAsked).toEqual([
    "set-option",
    "-pt",
    "%9",
    "remain-on-exit",
    "failed",
  ]);
  // macOS gives every process it starts its text encoding.
  const { __CF_USER_TEXT_ENCODING, ...env } = ran.launch!.env;
  expect(env).toEqual({
    PATH: "/usr/bin:/bin",
    CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
    PWD: PROJECT,
    TMUX: "/fixture/tmux.sock,1,0",
    TMUX_PANE: "%9",
  });
  expect(ran.launch!.args).toEqual(["launch", "claude-code", PROJECT]);
  expect(ran.status).toBe(3);
});

test("a pane that cannot keep itself runs no launch, and its program fails", () => {
  const ran = window(1);
  expect(ran.launch).toBeNull();
  expect(ran.status).not.toBe(0);
});
