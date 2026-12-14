import { validateHookData } from "../../src/utils/schema-validator";
import {
  hookSectionsError,
  hookSectionsOf,
} from "../../src/daemon/foundations/hook-sections";
import { sightingOfHook } from "../../src/daemon/foundations/session-sighting";
import { parseSessionId } from "../../src/daemon/foundations/session-id";
import { recordingInputProblem } from "../../src/daemon/recording-privacy";
import { lineOf } from "../../src/utils/transcript-line";
import { resumeCommand } from "../../src/claude-resume";
import {
  applyStatuslineReserve,
  statuslineReserve,
} from "../../src/utils/terminal-width";
import { SESSION_ENV, sessionIdFromEnv } from "../../src/renderer-cli";
import {
  ANTIGRAVITY_PROMPT_DRIVER,
  ANTIGRAVITY_SESSION_ENV,
} from "../../src/agents/antigravity";
import {
  REGISTERED_AGENTS,
  agentById,
  agentForHook,
  promptDriverFor,
} from "../../src/agents/registry";
import {
  promptState,
  refusalFor,
  stripSgr,
} from "../../src/claude-input/prompt-screen";
import { ABSENT, ok } from "../../src/utils/outcome";
import type { RenderHookData } from "../../src/utils/claude";

const CONV_ID = (() => {
  const parsed = parseSessionId("3a0378a0-5abd-4b14-aefd-1bfdd0b08cd9");
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.id;
})();

const ACTIVE_AGY_HOOK = {
  product: "antigravity",
  version: "1.5.29",
  session_id: CONV_ID,
  conversation_id: CONV_ID,
  conversation_title: "Integrate Antigravity CLI",
  transcript_path:
    "/Users/alice/.gemini/antigravity-cli/brain/3a0378a0-5abd-4b14-aefd-1bfdd0b08cd9/.system_generated/logs/transcript.jsonl",
  cwd: "/work/cc-candybar",
  workspace: {
    current_dir: "/work/cc-candybar",
    project_dir: "/work/cc-candybar",
    added_dirs: ["/work/other"],
  },
  model: {
    id: "gemini-4-neon",
    display_name: "Gemini 4 Neon",
    effort: "high",
  },
  context_window: {
    context_window_size: 1_000_000,
    used_percentage: 27.5,
    remaining_percentage: 72.5,
    total_input_tokens: 275_000,
    total_output_tokens: 4_200,
    current_usage: {
      input_tokens: 15_000,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 260_000,
      output_tokens: 900,
    },
  },
  exceeds_200k_tokens: true,
  cost: {
    total_usd: 1.42,
    subagent_usd: 0.12,
    estimated: true,
  },
  quota: {
    "gemini-5h": {
      remaining_fraction: 0.65,
      reset_time: "2026-12-11T15:00:00Z",
    },
    "gemini-weekly": {
      remaining_fraction: 0.8,
      reset_time: "2026-12-18T00:00:00Z",
    },
    "3p-5h": {
      remaining_fraction: 0.95,
      reset_time: "2026-12-11T16:00:00Z",
    },
    "3p-weekly": {
      remaining_fraction: 0.9,
      reset_time: "2026-12-18T00:00:00Z",
    },
  },
  agent_state: "working",
  cycle_mode: "auto",
  sandbox: "seatbelt",
  plan_tier: "ultra",
  vcs: { branch: "main", dirty: true },
  terminal_width: 180,
  vim: { mode: "INSERT" },
  tool_confirmation_pending: false,
  subagents: { active: 1, total: 2 },
  artifact_count: 1,
  task_count: 0,
  pending_input_count: 0,
  email: "alice@example.com",
};

const STARTUP_AGY_HOOK = {
  product: "antigravity",
  version: "1.5.29",
  session_id: "",
  conversation_id: "",
  transcript_path: "",
  cwd: "/work/cc-candybar",
  workspace: {
    current_dir: "/work/cc-candybar",
    project_dir: "/work/cc-candybar",
  },
  model: null,
  context_window: {
    context_window_size: 0,
    used_percentage: 0,
    remaining_percentage: 100,
    total_input_tokens: 0,
    total_output_tokens: 0,
  },
  exceeds_200k_tokens: null,
  terminal_width: 140,
  email: "alice@example.com",
};

describe("Antigravity CLI hook schema validation", () => {
  test("active Antigravity payload validates with zero unknown fields", () => {
    const { data, report } = validateHookData(ACTIVE_AGY_HOOK);
    expect(data).not.toBeNull();
    expect(report.missingRequired).toEqual([]);
    expect(report.typeMismatches).toEqual([]);
    expect(report.unknownTopLevelFields).toEqual([]);
  });

  test("pre-conversation startup payload (model: null, session_id: '') validates cleanly", () => {
    const { data, report } = validateHookData(STARTUP_AGY_HOOK);
    expect(data).not.toBeNull();
    expect(report.missingRequired).toEqual([]);
    expect(report.typeMismatches).toEqual([]);
    expect(report.unknownTopLevelFields).toEqual([]);
  });

  test("unknown fields on Antigravity payloads are still surfaced", () => {
    const { data, report } = validateHookData({
      ...ACTIVE_AGY_HOOK,
      brand_new_agy_field: 123,
    });
    expect(data).not.toBeNull();
    expect(report.unknownTopLevelFields).toEqual(["brand_new_agy_field"]);
  });

  test("Claude Code payloads still reject model: null", () => {
    const { report } = validateHookData({
      session_id: "claude-1",
      cwd: "/work",
      model: null,
      workspace: { current_dir: "/work", project_dir: "/work" },
    });
    expect(report.missingRequired).toEqual(
      expect.arrayContaining(["model.id", "model.display_name"]),
    );
  });
});

describe("Antigravity CLI hook sections", () => {
  test("maps cost.total_usd, context_window, and Gemini quota buckets", () => {
    const sections = hookSectionsOf(ACTIVE_AGY_HOOK);
    expect(hookSectionsError(sections)).toBeNull();
    expect(sections.totalCostUsd).toEqual(ok(1.42));
    expect(sections.costMetrics).toEqual(ABSENT);
    expect(sections.contextWindow).toMatchObject({
      kind: "ok",
      value: { context_window_size: 1_000_000, used_percentage: 27.5 },
    });
    expect(sections.fiveHour).toEqual(
      ok({
        used_percentage: expect.closeTo(35, 5),
        resets_at: Math.floor(Date.parse("2026-12-11T15:00:00Z") / 1000),
      }),
    );
    expect(sections.sevenDay).toEqual(
      ok({
        used_percentage: expect.closeTo(20, 5),
        resets_at: Math.floor(Date.parse("2026-12-18T00:00:00Z") / 1000),
      }),
    );
  });

  test("selects 3p quota buckets for non-Gemini models", () => {
    const sections = hookSectionsOf({
      ...ACTIVE_AGY_HOOK,
      model: { id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6" },
    });
    expect(sections.fiveHour).toEqual(
      ok({
        used_percentage: expect.closeTo(5, 5),
        resets_at: Math.floor(Date.parse("2026-12-11T16:00:00Z") / 1000),
      }),
    );
    expect(sections.sevenDay).toEqual(
      ok({
        used_percentage: expect.closeTo(10, 5),
        resets_at: Math.floor(Date.parse("2026-12-18T00:00:00Z") / 1000),
      }),
    );
  });

  test("maps zero-sized startup context_window and disabled/untouched quota buckets to ABSENT", () => {
    const sections = hookSectionsOf({
      ...STARTUP_AGY_HOOK,
      quota: {
        "gemini-5h": { remaining_fraction: 1, disabled: true },
        "gemini-weekly": { remaining_fraction: 1 },
      },
    });
    expect(hookSectionsError(sections)).toBeNull();
    expect(sections.contextWindow).toEqual(ABSENT);
    expect(sections.fiveHour).toEqual(ABSENT);
    expect(sections.sevenDay).toEqual(ABSENT);
  });
});

describe("Antigravity CLI session sighting & privacy", () => {
  test("extracts agent, effort, sessionName, activity, pid, and capabilities while stripping private email", () => {
    const withCustomProfile = {
      ...ACTIVE_AGY_HOOK,
      agent: { name: "my-custom-profile" },
    } as unknown as RenderHookData;
    const sighting = sightingOfHook(
      withCustomProfile,
      CONV_ID,
      hookSectionsOf(withCustomProfile),
      undefined,
      undefined,
      7777,
    );
    expect(sighting.agent).toBe("antigravity");
    expect(sighting.pid).toBe(7777);
    expect(sighting.model).toEqual({
      id: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
    });
    expect(sighting.facts?.effortLevel).toBe("high");
    expect(sighting.facts?.sessionName).toBe("Integrate Antigravity CLI");
    expect(sighting.facts?.activity).toBe("busy");
    expect(sighting.capabilities.actions).toBe("pane");
    expect(sighting.capabilities.facts).toEqual(
      expect.arrayContaining([
        "cost",
        "context",
        "rateLimits",
        "activity",
        "effort",
        "sessionName",
      ]),
    );
    // Private PII fields (email) are stripped at the sighting boundary.
    expect(sighting.fields?.email).toBeUndefined();
  });

  test("handles model: null on startup without throwing", () => {
    const startup = STARTUP_AGY_HOOK as unknown as RenderHookData;
    const sighting = sightingOfHook(
      startup,
      CONV_ID,
      hookSectionsOf(startup),
      undefined,
      undefined,
      8888,
    );
    expect(sighting.agent).toBe("antigravity");
    expect(sighting.model).toEqual({ id: "", displayName: "" });
    expect(sighting.pid).toBe(8888);
  });

  test("recordingInputProblem refuses any sighting carrying private field 'email'", () => {
    const startup = STARTUP_AGY_HOOK as unknown as RenderHookData;
    const sighting = sightingOfHook(startup, CONV_ID, hookSectionsOf(startup));
    const poisoned = {
      ...sighting,
      fields: { ...(sighting.fields ?? {}), email: "alice@example.com" },
    };
    const problem = recordingInputProblem({
      handed: [],
      runEvidence: [],
      event: {
        kind: "request",
        requestId: "r1",
        context: {
          sighting: poisoned,
          origin: { cwd: "/work", args: [] },
          hints: {},
        },
      },
    } as never);
    expect(problem).toContain("email");
  });
});

describe("Antigravity CLI transcript parsing", () => {
  test("parses USER_INPUT (with leading slash command), SYSTEM_MESSAGE, PLANNER_RESPONSE (usage + tools + update_steps), and GENERIC", () => {
    const userLine = JSON.stringify({
      step_index: 0,
      type: "USER_INPUT",
      created_at: "2026-12-11T10:00:00.000Z",
      content: "<USER_REQUEST>\n/goal integrate antigravity\n</USER_REQUEST>",
    });
    const parsedUser = lineOf(userLine);
    expect(parsedUser).toMatchObject({
      kind: "entry",
      entry: {
        kind: "prompt",
        timestampMs: Date.parse("2026-12-11T10:00:00.000Z"),
        activity: { command: "/goal" },
      },
    });

    const sysLine = JSON.stringify({
      step_index: 1,
      type: "SYSTEM_MESSAGE",
      created_at: "2026-12-11T10:00:01.000Z",
      content: "system reminder",
    });
    expect(lineOf(sysLine)).toMatchObject({
      kind: "entry",
      entry: { kind: "claude-code" },
    });

    const plannerLine = JSON.stringify({
      step_index: 2,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-11T10:00:05.000Z",
      model: "gemini-4-neon",
      input_tokens: 12_000,
      cache_read_tokens: 9_000,
      output_tokens: 350,
      tool_calls: [
        {
          name: "read_file",
          args: { Path: "/work/src/index.ts" },
        },
        {
          name: "update_steps",
          args: {
            steps: JSON.stringify([
              { title: "Wire hooks", status: "done" },
              { title: "Add tests", status: "in_progress" },
            ]),
          },
        },
      ],
    });
    const parsedPlanner = lineOf(plannerLine);
    expect(parsedPlanner).toMatchObject({
      kind: "entry",
      entry: {
        kind: "response",
        message: {
          id: "agy-step-2",
          model: "gemini-4-neon",
          stopReason: "tool_use",
          usage: {
            input_tokens: 12_000,
            cache_read_input_tokens: 9_000,
            output_tokens: 350,
          },
        },
        activity: {
          started: [
            { id: "agy-step-3", name: "read_file" },
            { id: "agy-step-4", name: "update_steps" },
          ],
          todos: [
            { text: "Wire hooks", done: true, active: false },
            { text: "Add tests", done: false, active: true },
          ],
        },
      },
    });

    // Both backgrounded (`RUNNING`) and synchronous (`DONE`) GENERIC entries
    // have returned to the planner and close their tool-call step.
    const backgroundedGeneric = JSON.stringify({
      step_index: 3,
      type: "GENERIC",
      status: "RUNNING",
      created_at: "2026-12-11T10:00:06.000Z",
    });
    expect(lineOf(backgroundedGeneric)).toMatchObject({
      kind: "entry",
      entry: {
        kind: "tool-result",
        activity: { finished: ["agy-step-3"] },
      },
    });

    const doneGeneric = JSON.stringify({
      step_index: 4,
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-11T10:00:07.000Z",
    });
    expect(lineOf(doneGeneric)).toMatchObject({
      kind: "entry",
      entry: {
        kind: "tool-result",
        activity: { finished: ["agy-step-4"] },
      },
    });
  });
});

describe("Antigravity CLI resume, width, env, and prompt detection", () => {
  test("resumeCommand emits agy --resume for real UUIDs and bare agy for synthetic startup IDs", () => {
    expect(
      resumeCommand(
        {
          project_dir: "/work/cc-candybar",
          added_dirs: ["/work/other"],
        },
        CONV_ID,
        undefined,
        "antigravity",
      ),
    ).toBe(
      `cd /work/cc-candybar && agy --resume ${CONV_ID} --add-dir /work/other`,
    );

    expect(
      resumeCommand(
        {
          project_dir: "/work/cc-candybar",
          added_dirs: [],
        },
        "agy-pid-1234",
        undefined,
        "antigravity",
      ),
    ).toBe("cd /work/cc-candybar && agy");
  });

  test("statuslineReserve reserves 0 columns for antigravity and 2 for claude-code", () => {
    expect(statuslineReserve("antigravity")).toBe(0);
    expect(statuslineReserve("claude-code")).toBe(2);
    expect(applyStatuslineReserve(120, "antigravity")).toBe(120);
    expect(applyStatuslineReserve(120, "claude-code")).toBe(118);
  });

  test("sessionIdFromEnv checks CLAUDE_CODE_SESSION_ID then ANTIGRAVITY_CONVERSATION_ID", () => {
    expect(sessionIdFromEnv({})).toBeUndefined();
    expect(sessionIdFromEnv({ [ANTIGRAVITY_SESSION_ENV]: CONV_ID })).toBe(
      CONV_ID,
    );
    expect(
      sessionIdFromEnv({
        [SESSION_ENV]: "",
        [ANTIGRAVITY_SESSION_ENV]: CONV_ID,
      }),
    ).toBe(CONV_ID);
    expect(
      sessionIdFromEnv({
        [SESSION_ENV]: "claude-session",
        [ANTIGRAVITY_SESSION_ENV]: CONV_ID,
      }),
    ).toBe("claude-session");
  });

  test("promptState detects Antigravity empty, placeholder, draft, picker, and in-mode screens", () => {
    const rule = "─".repeat(50);
    const esc = String.fromCharCode(0x1b);

    // Empty bare prompt
    expect(
      promptState(
        { inMode: false, screen: ["output", rule, "> ", rule, "status"] },
        ANTIGRAVITY_PROMPT_DRIVER,
      ),
    ).toEqual({ kind: "ready" });

    // Colored placeholder text in styledScreen -> ready (not a draft)
    const placeholderStyled = `${esc}[38;2;255;255;255m> ${esc}[39m ${esc}[38;2;120;120;120mAuto mode — type a message${esc}[39m`;
    expect(
      promptState(
        {
          inMode: false,
          screen: ["output", rule, stripSgr(placeholderStyled), rule, "status"],
          styledScreen: ["output", rule, placeholderStyled, rule, "status"],
        },
        ANTIGRAVITY_PROMPT_DRIVER,
      ),
    ).toEqual({ kind: "ready" });

    // Plain user draft after `>` -> draft (refused safely because agy has no Ctrl+S)
    const draftStyled = `${esc}[38;2;255;255;255m>${esc}[39m half typed thought`;
    expect(
      promptState(
        {
          inMode: false,
          screen: ["output", rule, stripSgr(draftStyled), rule, "status"],
          styledScreen: ["output", rule, draftStyled, rule, "status"],
        },
        ANTIGRAVITY_PROMPT_DRIVER,
      ),
    ).toEqual({ kind: "draft" });
    expect(refusalFor("draft", ANTIGRAVITY_PROMPT_DRIVER)).toContain(
      "Antigravity CLI",
    );

    // Modal picker with no rules framing `>` -> no-prompt
    expect(
      promptState(
        {
          inMode: false,
          screen: ["Select model:", "> Gemini 4 Neon", "  Claude Sonnet 4.6"],
        },
        ANTIGRAVITY_PROMPT_DRIVER,
      ),
    ).toEqual({ kind: "no-prompt" });

    // Copy mode
    expect(
      promptState(
        { inMode: true, screen: [rule, "> ", rule] },
        ANTIGRAVITY_PROMPT_DRIVER,
      ),
    ).toEqual({ kind: "in-mode" });
  });
});

describe("Unified pluggable AgentDefinition registry", () => {
  test("Claude Code, Muse, and Antigravity are all registered equal consumers of AgentDefinition", () => {
    expect(REGISTERED_AGENTS.map((a) => a.id)).toEqual(
      expect.arrayContaining(["claude-code", "muse", "antigravity"]),
    );
    expect(agentById("claude-code")?.prompt).toBeDefined();
    expect(agentById("antigravity")?.prompt).toBe(ANTIGRAVITY_PROMPT_DRIVER);
    expect(agentById("muse")?.prompt).toBeUndefined();
    expect(promptDriverFor("muse")).toBeUndefined();

    // Hook dispatch resolves each agent cleanly through one table
    expect(agentForHook({ session_id: "c1" }).id).toBe("claude-code");
    expect(agentForHook({ agent: { name: "muse", pid: 10 } }).id).toBe("muse");
    expect(agentForHook({ product: "antigravity" }).id).toBe("antigravity");
    expect(agentForHook({ agent: { name: "codex", pid: 20 } })).toMatchObject({
      id: "codex",
      usesParentPid: false,
      hook: { capabilities: { actions: "menu" } },
    });
  });
});
