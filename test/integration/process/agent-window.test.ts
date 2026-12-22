// [LAW:verifiable-goals] The program a launch window runs, run as tmux runs
// it: in the server's environment, with tmux's TMUX, TMUX_PANE and TERM for
// the new pane, reading the launch script out of the tmux buffer it names.
// The launch gets the session's environment alone, every value as it was,
// less every variable that places the clicked session, in the project, and
// the buffer is deleted. A buffer that cannot be read runs nothing.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launchScript, windowProgram } from "../../../src/daemon/agent-window";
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
// The session's PATH finds the node this test runs under.
const SESSION_PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
const SESSION_ENV = {
  ...Object.fromEntries(FRESH_AGENT_UNSET.map((name) => [name, "placed"])),
  PATH: SESSION_PATH,
  CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
  TMUX: "/fixture/tmux.sock,1,0",
  TMUX_PANE: "%7",
  // A relayed session reports its feeder's terminal, or none.
  TERM: "xterm-kitty",
  PWD: "/home/me/elsewhere",
  OLDPWD: "/home/me",
  // A value holding what a shell reads specially, an empty one, and a name
  // that is no shell identifier, which only `env` itself can set.
  "ccb-not.an_identifier": "kept",
  QUOTED: `it's "$HOME" \`id\` $(id) \\\n;`,
  EMPTY: "",
};
const SOCKET = "/fixture/tmux.sock";
const BUFFER = "cc-candybar-launch-test";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-window-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

// A bundle that records what node ran it with and fails, and a `tmux` that
// holds `buffer` as its one buffer, logs each call, and fails a read when
// `readable` is false.
function fixture(buffer: string, readable: boolean) {
  const ranFile = path.join(dir, "ran.json");
  fs.writeFileSync(
    path.join(dir, "index.mjs"),
    'import fs from "node:fs";\n' +
      `fs.writeFileSync(${JSON.stringify(ranFile)}, JSON.stringify({ env: process.env, args: process.argv.slice(2) }));\n` +
      "process.exit(3);\n",
  );
  const held = path.join(dir, "buffer");
  fs.writeFileSync(held, buffer);
  const calls = path.join(dir, "tmux-calls");
  const tmux = path.join(dir, "tmux");
  fs.writeFileSync(
    tmux,
    "#!/bin/sh\n" +
      `echo "$*" >> '${calls}'\n` +
      'case "$3" in\n' +
      (readable
        ? `  save-buffer) cat '${held}' ;;\n`
        : `  save-buffer) echo "no buffer $5" >&2; exit 1 ;;\n`) +
      "  delete-buffer) ;;\n" +
      "  *) exit 64 ;;\n" +
      "esac\n",
    { mode: 0o755 },
  );
  const [program, ...args] = windowProgram(tmux, SOCKET, BUFFER);
  const run = () =>
    spawnSync(program!, args, {
      env: SERVER_ENV,
      cwd: dir,
      timeout: 10_000,
      encoding: "utf8",
    });
  return {
    run,
    ran: () =>
      fs.existsSync(ranFile)
        ? (JSON.parse(fs.readFileSync(ranFile, "utf8")) as {
            env: Record<string, string>;
            args: string[];
          })
        : null,
    calls: () => fs.readFileSync(calls, "utf8").trim().split("\n"),
  };
}

const ACT = (bundle: string) => ({
  bundle,
  agent: startableAgentOf("claude-code")!.id,
  dir: PROJECT,
});

test("the launch runs in the session's environment alone, in the project, and the buffer is deleted", () => {
  const f = fixture(
    launchScript(SESSION_ENV, ACT(path.join(dir, "index.mjs"))),
    true,
  );
  const ran = f.run();
  const launch = f.ran()!;
  // macOS gives every process it starts its text encoding.
  const { __CF_USER_TEXT_ENCODING, ...env } = launch.env;
  expect(env).toEqual({
    PATH: SESSION_PATH,
    CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
    "ccb-not.an_identifier": "kept",
    QUOTED: SESSION_ENV.QUOTED,
    EMPTY: "",
    PWD: PROJECT,
    TMUX: "/fixture/tmux.sock,1,0",
    TMUX_PANE: "%9",
    TERM: "tmux-256color",
  });
  expect(launch.args).toEqual(["launch", "claude-code", PROJECT]);
  expect(ran.status).toBe(3);
  expect(f.calls()).toEqual([
    `-S ${SOCKET} save-buffer -b ${BUFFER} -`,
    `-S ${SOCKET} delete-buffer -b ${BUFFER}`,
  ]);
});

test("a buffer that cannot be read runs nothing and says tmux's reason", () => {
  const f = fixture(
    launchScript(SESSION_ENV, ACT(path.join(dir, "index.mjs"))),
    false,
  );
  const ran = f.run();
  expect(ran.status).not.toBe(0);
  expect(ran.stderr).toContain(`no buffer ${BUFFER}`);
  expect(f.ran()).toBeNull();
  expect(f.calls()).toEqual([`-S ${SOCKET} save-buffer -b ${BUFFER} -`]);
});
