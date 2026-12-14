import { sightingOfHook } from "../../src/daemon/foundations/session-sighting";
import { agentForHook } from "../../src/agents/registry";
import { parseSessionId } from "../../src/daemon/foundations/session-id";
import type { RenderHookData } from "../../src/utils/claude";

const sessionId = (() => {
  const parsed = parseSessionId("11111111-2222-3333-4444-555555555555");
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.id;
})();

function hook(extra: Partial<RenderHookData> = {}): RenderHookData {
  return {
    session_id: sessionId,
    transcript_path: "/tmp/transcript.jsonl",
    cwd: "/work",
    model: { id: "claude-sonnet-5", display_name: "Sonnet 5" },
    workspace: { current_dir: "/work", project_dir: "/work" },
    ...extra,
  } as RenderHookData;
}

// The sighting the checkpoint makes of a hook: of the agent the hook is, for
// a conversation already started.
function sight(
  h: RenderHookData,
  currentDir?: string,
  reportedPid?: number,
): ReturnType<typeof sightingOfHook> {
  const choice = agentForHook(h as unknown as Record<string, unknown>);
  if (choice.kind !== "chosen") throw new Error(choice.reason);
  const { agent } = choice;
  return sightingOfHook(
    h,
    agent,
    { id: sessionId, conversation: "started", dataDir: undefined },
    agent.hook.parse(h as unknown as Record<string, unknown>, reportedPid),
    undefined,
    currentDir,
    reportedPid,
  );
}

describe("sightingOfHook", () => {
  it("carries identity, workspace, model and transcript", () => {
    const sighting = sight(hook());
    expect(sighting).toMatchObject({
      v: 1,
      sessionId,
      agent: "claude-code",
      workspace: { currentDir: "/work", projectDir: "/work" },
      model: { id: "claude-sonnet-5", displayName: "Sonnet 5" },
      transcript: { path: "/tmp/transcript.jsonl" },
      conversation: "started",
    });
  });

  it("maps cost, context and rate limits from the parsed sections", () => {
    const full = hook({
      cost: {
        total_cost_usd: 1.5,
        total_duration_ms: 2000,
        total_api_duration_ms: 900,
        total_lines_added: 10,
        total_lines_removed: 3,
      },
      context_window: {
        context_window_size: 200000,
        used_percentage: 42,
        current_usage: {
          input_tokens: 100,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 80,
        },
      },
      rate_limits: {
        five_hour: { used_percentage: 12, resets_at: 1890000000 },
      },
      effort: { level: "high" },
      session_name: "my session",
    });
    const sighting = sight(full);
    expect(sighting.facts).toEqual({
      costUsd: 1.5,
      durationMs: 2000,
      apiDurationMs: 900,
      linesAdded: 10,
      linesRemoved: 3,
      context: {
        windowSize: 200000,
        usedPercentage: 42,
        currentUsage: {
          inputTokens: 100,
          cacheCreationInputTokens: 5,
          cacheReadInputTokens: 80,
        },
      },
      rateLimits: { fiveHour: { usedPercentage: 12, resetsAt: 1890000000 } },
      effortLevel: "high",
      sessionName: "my session",
    });
  });

  it("omits a section that failed to parse instead of reading it as zero", () => {
    const broken = hook({ cost: { total_cost_usd: "lots" } as never });
    const sighting = sight(broken);
    expect(sighting.facts?.costUsd).toBeUndefined();
  });

  it("keeps 'answered: not yet' null distinct from an absent fact", () => {
    const fresh = hook({
      context_window: { context_window_size: 200000, current_usage: null },
    });
    const sighting = sight(fresh);
    expect(sighting.facts?.context?.currentUsage).toBeNull();
    const bare = sight(hook());
    expect(bare.facts?.context).toBeUndefined();
  });

  it("omits already-modeled core keys from sighting.fields while preserving extra template fields", () => {
    const rich = hook({
      model: { id: "claude-sonnet-5", display_name: "Sonnet 5", tier: "max" } as never,
      workspace: {
        current_dir: "/work",
        project_dir: "/work",
        added_dirs: ["/extra"],
        custom: "keep",
      } as never,
      version: "2.1.0",
    });
    const sighting = sight(rich);
    expect(sighting.fields).toEqual({
      cwd: "/work",
      version: "2.1.0",
      model: { tier: "max" },
      workspace: { custom: "keep" },
    });
    expect(sighting.fields).not.toHaveProperty("session_id");
    expect(sighting.fields).not.toHaveProperty("transcript_path");
  });

  it("ignores malformed feeder, pid, effort, and session_name fields from untrusted hooks", () => {
    const bad = hook({
      feeder: { name: 42, pid: 0 },
      effort: { level: 99 },
      session_name: 123,
    } as never);
    const sighting = sight(bad, "/work", 777);
    expect(sighting.agent).toBe("claude-code");
    expect(sighting.pid).toBe(777);
    expect(sighting.facts?.effortLevel).toBeUndefined();
    expect(sighting.facts?.sessionName).toBeUndefined();
  });

  it("does not fall back to reportedPid for non-Claude feeders that omit feeder.pid", () => {
    const museHook = hook({ feeder: { name: "muse" } } as never);
    const sighting = sight(museHook, "/work", 777);
    expect(sighting.agent).toBe("muse");
    expect(sighting.pid).toBeUndefined();
    expect(sighting.fields).not.toHaveProperty("feeder");
  });

  // Claude Code names the persona a session runs as (`--agent`) in its own
  // `agent` field: the session stays Claude Code's, with its own process,
  // and templates still read the persona.
  it("keeps a Claude Code session started with --agent as Claude Code's", () => {
    const persona = hook({ agent: { name: "security-reviewer" } } as never);
    const sighting = sight(persona, "/work", 777);
    expect(sighting.agent).toBe("claude-code");
    expect(sighting.pid).toBe(777);
    expect(sighting.fields).toMatchObject({ agent: { name: "security-reviewer" } });
  });
});
