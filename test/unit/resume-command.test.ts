import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { MUSE_AGENT_DEF } from "../../src/agents/muse";
import type { AgentLaunch, AgentWorkspace } from "../../src/agents/types";
import { resumeLineOf } from "../helpers/resume-line";

const resumeCommand = (
  workspace: AgentWorkspace,
  conversation: string | null,
  configDir: string | undefined,
) => resumeLineOf(CLAUDE_CODE_AGENT.launch, workspace, conversation, configDir);

const at = (project_dir: string, added_dirs: string[] = []) => ({
  project_dir,
  added_dirs,
});

describe("Claude Code's resume command", () => {
  test("starts a session with no conversation yet afresh", () => {
    expect(resumeCommand(at("/p"), null, undefined)).toBe("cd /p && claude");
  });

  test("cds to the launch directory and resumes the session", () => {
    expect(resumeCommand(at("/Users/a/code/x"), "0b1c-2d", undefined)).toBe(
      "cd /Users/a/code/x && claude --resume 0b1c-2d",
    );
  });

  test("carries the session's configuration directory", () => {
    expect(resumeCommand(at("/p"), "s", "/Users/a/.claude.zai")).toBe(
      "cd /p && CLAUDE_CONFIG_DIR=/Users/a/.claude.zai claude --resume s",
    );
  });

  test("passes each added directory again", () => {
    expect(resumeCommand(at("/p", ["/lib", "/my docs"]), "s", undefined)).toBe(
      "cd /p && claude --resume s --add-dir /lib --add-dir '/my docs'",
    );
  });

  test("single-quotes a word the shell would split or expand", () => {
    expect(resumeCommand(at("/tmp/it's a dir"), "s", "/c $HOME")).toBe(
      `cd '/tmp/it'\\''s a dir' && CLAUDE_CONFIG_DIR='/c $HOME' claude --resume s`,
    );
  });

  test("quotes a leading = that zsh would expand", () => {
    expect(resumeCommand(at("=p"), "s", undefined)).toBe(
      "cd '=p' && claude --resume s",
    );
  });
});

describe("the resume command of an agent's launch", () => {
  // An agent whose sessions can be started but whose conversations cannot be
  // continued: its definition states a start and no resume.
  const START_ONLY: AgentLaunch = {
    start: (workspace, dataDir) => ({
      dir: workspace.project_dir,
      env: dataDir === undefined ? [] : [["TERN_HOME", dataDir]],
      program: "tern",
      args: ["chat"],
    }),
    resume: null,
  };

  test("starts an agent that cannot resume afresh before a conversation", () => {
    expect(resumeLineOf(START_ONLY, at("/p"), null, "/h")).toBe(
      "cd /p && TERN_HOME=/h tern chat",
    );
  });

  test("offers no command for a conversation the agent cannot continue", () => {
    expect(resumeLineOf(START_ONLY, at("/p"), "s", undefined)).toBeNull();
  });

  test("offers none for an agent cc-candybar cannot start", () => {
    expect(
      resumeLineOf(MUSE_AGENT_DEF.launch, at("/p"), null, undefined),
    ).toBeNull();
  });
});
