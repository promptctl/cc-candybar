// [LAW:verifiable-goals] `cc-candybar launch` refuses at once, with a
// shell's status: a program that is not there, one that cannot run, and a
// directory that is not there each say why.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { STARTABLE_AGENTS } from "../../../src/agents/registry";
import { testDir } from "../../helpers/test-end";

// The command from source, as the daemon's tier runs it: node with tsx's
// loader over src/index.ts.
const tsxLoader = pathToFileURL(
  createRequire(path.join(process.cwd(), "package.json")).resolve("tsx"),
).href;
const launchCommand = [
  process.execPath,
  "--import",
  tsxLoader,
  path.join(process.cwd(), "src", "index.ts"),
  "launch",
];

// [LAW:one-source-of-truth] A stub for the program of every agent candybar
// can start, named as its definition names it.
function stubAgent(root: string): string {
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  for (const { launchable } of STARTABLE_AGENTS) {
    const agent = path.join(bin, launchable.launch.program);
    fs.writeFileSync(agent, "#!/bin/sh\n");
    fs.chmodSync(agent, 0o755);
  }
  return bin;
}

test("an agent that is not there is said at once, with a shell's status", () => {
  const root = testDir("ccb-launch-missing-");
  const empty = path.join(root, "bin");
  fs.mkdirSync(empty);
  const ran = spawnSync(
    launchCommand[0]!,
    [...launchCommand.slice(1), "claude-code"],
    {
      env: { ...process.env, PATH: empty },
      cwd: root,
      encoding: "utf8",
    },
  );
  expect(ran.status).toBe(127);
  expect(ran.stderr).toContain(
    "cc-candybar launch: could not start Claude Code: claude is not on PATH",
  );
});

test("a program found that cannot run is said at once, with a shell's status", () => {
  const root = testDir("ccb-launch-unrunnable-");
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  // There, and not executable.
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\n", { mode: 0o644 });
  const ran = spawnSync(
    launchCommand[0]!,
    [...launchCommand.slice(1), "claude-code"],
    {
      env: { ...process.env, PATH: bin },
      cwd: root,
      encoding: "utf8",
    },
  );
  expect(ran.status).toBe(126);
  expect(ran.stderr).toContain(
    "cc-candybar launch: could not start Claude Code: claude cannot be run (EACCES)",
  );
});

test("a directory that is not there is said at once, blaming the directory and not the agent", () => {
  const root = testDir("ccb-launch-nodir-");
  const missing = path.join(root, "gone");
  const ran = spawnSync(
    launchCommand[0]!,
    [...launchCommand.slice(1), "claude-code", missing],
    {
      env: { ...process.env, PATH: stubAgent(root) },
      cwd: root,
      encoding: "utf8",
    },
  );
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(
    `cc-candybar launch: could not start Claude Code: working directory does not exist: ${missing}`,
  );
});
