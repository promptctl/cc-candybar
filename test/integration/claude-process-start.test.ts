// [LAW:verifiable-goals] When a Claude Code process started is read from its
// own record: a process with none has no start and says nothing, and a record
// that is there and does not read has none either and the log says why.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeProcessStart } from "../../src/daemon/tmux-source-edge";

let configDir: string;
let logged: string[];
const log = (_level: string, line: string): void => void logged.push(line);
const recordOf = (pid: number): string =>
  path.join(configDir, "sessions", `${pid}.json`);

beforeEach(() => {
  configDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-process-start-")),
  );
  fs.mkdirSync(path.join(configDir, "sessions"));
  logged = [];
});
afterEach(() => fs.rmSync(configDir, { recursive: true, force: true }));

test("a process's record says when it started", () => {
  fs.writeFileSync(
    recordOf(7),
    JSON.stringify({
      kind: "interactive",
      entrypoint: "cli",
      sessionId: "s1",
      pid: 7,
      procStart: "Mon 09:00",
      pidDomain: "host",
    }),
  );
  expect(claudeProcessStart(path.join(configDir, "sessions"), 7, log)).toBe(
    "Mon 09:00",
  );
  expect(logged).toEqual([]);
});

test("a process with no record has no start, and that is ordinary", () => {
  expect(claudeProcessStart(path.join(configDir, "sessions"), 8, log)).toBeNull();
  expect(logged).toEqual([]);
});

test("a record that does not read gives no start, and the log says which process and why", () => {
  fs.writeFileSync(recordOf(9), "{ cut short");
  expect(claudeProcessStart(path.join(configDir, "sessions"), 9, log)).toBeNull();
  expect(logged).toEqual([
    expect.stringMatching(
      /record of process 9 did not read, so a session new to it continues none: /,
    ),
  ]);
});
