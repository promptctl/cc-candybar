// The host's resolution of a session's CLAUDE_CONFIG_DIR into the
// `claudeConfigDir` hint, against the client's cwd.

import os from "node:os";
import path from "node:path";
import {
  CLAUDE_CONFIG_DIR_ENV,
  claudeConfigDir,
  detectClaudeConfigDir,
} from "../../../src/claude-settings";

const hint = (raw: string | undefined) =>
  detectClaudeConfigDir({ [CLAUDE_CONFIG_DIR_ENV]: raw }, "/work/proj");

test("the first entry, absolute against the client's cwd; blank is the default", () => {
  expect(hint(undefined)).toBeUndefined();
  expect(hint("")).toBeUndefined();
  expect(hint(" ,/b")).toBeUndefined();
  expect(hint("/home/u/.claude-work")).toBe("/home/u/.claude-work");
  expect(hint(" /a , /b")).toBe("/a");
  expect(hint(".claude-work")).toBe("/work/proj/.claude-work");
  expect(hint("../x/./y/")).toBe("/work/x/y");
  expect(hint("../cfg//x/.")).toBe("/work/cfg/x");
  expect(hint("/m/../../..")).toBe("/");
});

test("no directory is ~/.claude", () => {
  expect(claudeConfigDir(undefined, "/home/test")).toBe(
    path.join("/home/test", ".claude"),
  );
});
