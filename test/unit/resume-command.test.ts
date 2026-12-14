import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { resumeLineOf, type LaunchedSession } from "../../src/agents/launch";
import { MUSE_AGENT_DEF } from "../../src/agents/muse";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const session = (
  projectDir: string,
  conversation: string | null,
  dataDir?: string,
  addedDirs: string[] = [],
): LaunchedSession => ({
  sessionId: sessionIdOf(conversation ?? "made-up-pending-id"),
  conversation: conversation === null ? "pending" : "started",
  ...(dataDir !== undefined && { dataDir }),
  workspace: { projectDir, addedDirs },
});

const resumeCommand = (s: LaunchedSession) =>
  resumeLineOf(CLAUDE_CODE_AGENT, s);

describe("Claude Code's resume command", () => {
  test("starts a session with no conversation yet afresh", () => {
    expect(resumeCommand(session("/p", null))).toBe("cd /p && claude");
  });

  test("starts one afresh under the session's configuration directory", () => {
    expect(resumeCommand(session("/p", null, "/Users/a/.claude.zai"))).toBe(
      "cd /p && CLAUDE_CONFIG_DIR=/Users/a/.claude.zai claude",
    );
  });

  test("cds to the launch directory and resumes the session", () => {
    expect(resumeCommand(session("/Users/a/code/x", "0b1c-2d"))).toBe(
      "cd /Users/a/code/x && claude --resume 0b1c-2d",
    );
  });

  test("carries the session's configuration directory", () => {
    expect(resumeCommand(session("/p", "s", "/Users/a/.claude.zai"))).toBe(
      "cd /p && CLAUDE_CONFIG_DIR=/Users/a/.claude.zai claude --resume s",
    );
  });

  test("passes each added directory again", () => {
    expect(
      resumeCommand(session("/p", "s", undefined, ["/lib", "/my docs"])),
    ).toBe("cd /p && claude --resume s --add-dir /lib --add-dir '/my docs'");
  });

  test("single-quotes a word the shell would split or expand", () => {
    expect(resumeCommand(session("/tmp/it's a dir", "s", "/c $HOME"))).toBe(
      `cd '/tmp/it'\\''s a dir' && CLAUDE_CONFIG_DIR='/c $HOME' claude --resume s`,
    );
  });

  test("quotes a leading = that zsh would expand", () => {
    expect(resumeCommand(session("=p", "s"))).toBe(
      "cd '=p' && claude --resume s",
    );
  });
});

test("an agent cc-candybar cannot start offers no resume command", () => {
  expect(resumeLineOf(MUSE_AGENT_DEF, session("/p", null))).toBeNull();
  expect(resumeLineOf(MUSE_AGENT_DEF, session("/p", "s"))).toBeNull();
});
