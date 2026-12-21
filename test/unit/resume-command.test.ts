import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import type { AgentLaunch } from "../../src/agents/types";
import {
  freshLaunchOf,
  launchableOf,
  resumeLineOf,
  type BornSession,
  type LaunchedSession,
} from "../../src/agents/launch";
import { ANTIGRAVITY_AGENT_DEF } from "../../src/agents/antigravity";
import { shellCommandLine } from "../../src/agent-command";
import { ok } from "../../src/utils/outcome";
import {
  MUSE_AGENT_DEF,
  selfNamedFeederDefinition,
} from "../../src/agents/muse";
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
    expect(resumeCommand(session("/p", null))).toBe(
      "cd /p && claude",
    );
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
      resumeCommand(session("/p", "s", "/c", ["/lib", "/my docs"])),
    ).toBe(
      "cd /p && CLAUDE_CONFIG_DIR=/c claude --resume s --add-dir /lib --add-dir '/my docs'",
    );
  });

  test("single-quotes a word the shell would split or expand", () => {
    expect(resumeCommand(session("/tmp/it's a dir", "s", "/c $HOME"))).toBe(
      `cd '/tmp/it'\\''s a dir' && CLAUDE_CONFIG_DIR='/c $HOME' claude --resume s`,
    );
  });

  test("quotes a leading = that zsh would expand", () => {
    expect(resumeCommand(session("=p", "s", "/c"))).toBe(
      "cd '=p' && CLAUDE_CONFIG_DIR=/c claude --resume s",
    );
  });
});

describe("the resume command of an agent's launch facts", () => {
  // Claude Code's definition with one launch fact changed.
  const agent = (change: Partial<AgentLaunch>) => ({
    ...CLAUDE_CODE_AGENT,
    launch: { ...CLAUDE_CODE_AGENT.launch, ...change },
  });

  test("offers none for a conversation an agent cannot continue, and still starts it before one", () => {
    const startOnly = agent({ resumeArgs: null });
    expect(resumeLineOf(startOnly, session("/p", "s", "/c"))).toBeNull();
    expect(resumeLineOf(startOnly, session("/p", null, "/c"))).toBe(
      "cd /p && CLAUDE_CONFIG_DIR=/c claude",
    );
  });

  test("starts an agent that takes no added directory without them", () => {
    const noDirs = agent({ addDirFlag: null });
    expect(resumeLineOf(noDirs, session("/p", "s", "/c", ["/lib"]))).toBe(
      "cd /p && CLAUDE_CONFIG_DIR=/c claude --resume s",
    );
  });

  test("sets the variables an agent always starts with", () => {
    const withEnv = agent({ env: [["MODE", "a b"]] });
    expect(resumeLineOf(withEnv, session("/p", null, "/c"))).toBe(
      "cd /p && MODE='a b' CLAUDE_CONFIG_DIR=/c claude",
    );
  });

  test("offers none for an agent cc-candybar cannot start", () => {
    const named = selfNamedFeederDefinition("codex");
    expect(resumeLineOf(named, session("/p", null))).toBeNull();
    expect(resumeLineOf(named, session("/p", "s"))).toBeNull();
  });

  test("resumes a Muse session by its id, with no added directories", () => {
    expect(
      resumeLineOf(MUSE_AGENT_DEF, session("/p", "s", undefined, ["/lib"])),
    ).toBe("cd /p && muse resume s");
  });
});

// The session a launch is born as, for an agent whose birth names one.
const bornAs = (session: BornSession, pid: number): string => {
  if (session.kind !== "known") throw new Error("born as no known session");
  return session.of(pid);
};

describe("what an agent's launch starts it with, and the session it names at birth", () => {
  const place = { projectDir: "/p", addedDirs: ["/lib"] };

  const CHOSEN = "0f6a1c2e-6b1d-4a7e-9c3b-2d5e8f4a1b6c";

  test("Claude Code starts under the id candybar chose and names its launch, and its session is that id", () => {
    const fresh = freshLaunchOf(CLAUDE_CODE_AGENT, place, "/c", CHOSEN, "launch-1");
    expect(shellCommandLine(fresh.command)).toBe(
      `cd /p && CLAUDE_CONFIG_DIR=/c CC_CANDYBAR_LAUNCH_ID=launch-1 claude --session-id ${CHOSEN} --add-dir /lib`,
    );
    expect(bornAs(fresh.session, 4242)).toBe(CHOSEN);
  });

  test("an agent that cannot start under the id candybar minted is refused before anything runs", () => {
    expect(() =>
      freshLaunchOf(CLAUDE_CODE_AGENT, place, "/c", "chosen-id", "launch-1"),
    ).toThrow('claude does not start under the session id "chosen-id"');
  });

  test("Antigravity CLI starts afresh, and its session is the one its hook names by its process", () => {
    const agy = launchableOf(ANTIGRAVITY_AGENT_DEF);
    if (agy === null) throw new Error("Antigravity CLI states no launch");
    const fresh = freshLaunchOf(
      agy,
      place,
      "/a",
      "chosen-id",
      "launch-1",
    );
    expect(shellCommandLine(fresh.command)).toBe(
      "cd /p && ANTIGRAVITY_APP_DATA_DIR=/a CC_CANDYBAR_LAUNCH_ID=launch-1 agy --add-dir /lib",
    );
    const sid = bornAs(fresh.session, 4242);
    // The id the agent's own pending tick from that process names.
    const parsed = ANTIGRAVITY_AGENT_DEF.hook.parse({ session_id: "" }, 4242);
    expect(parsed.identity).toEqual(
      ok({ rawId: sid, conversation: "pending" }),
    );
  });

  test("Muse starts afresh under its launch, and its session is the one its reports name", () => {
    const muse = launchableOf(MUSE_AGENT_DEF);
    if (muse === null) throw new Error("Muse states no launch");
    const fresh = freshLaunchOf(
      muse,
      place,
      undefined,
      "chosen-id",
      "launch-1",
    );
    expect(shellCommandLine(fresh.command)).toBe(
      "cd /p && CC_CANDYBAR_LAUNCH_ID=launch-1 muse",
    );
    expect(fresh.session).toEqual({ kind: "reported" });
  });
});
