import { validateHookData as validate } from "../../src/utils/schema-validator";
import { hookSectionsError } from "../../src/daemon/foundations/hook-sections";
import { sightingOfHook } from "../../src/daemon/foundations/session-sighting";
import {
  parseSessionId,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { lineOf } from "../../src/utils/transcript-line";
import {
  ANTIGRAVITY_AGENT_DEF,
  ANTIGRAVITY_PROMPT_DRIVER,
} from "../../src/agents/antigravity";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { MUSE_AGENT_DEF } from "../../src/agents/muse";
import { agentForHook, agentOf } from "../../src/agents/registry";
import {
  promptState,
  refusalFor,
  stripSgr,
  type PaneSnapshot,
} from "../../src/claude-input/prompt-screen";
import { ABSENT, failed, ok } from "../../src/utils/outcome";
import type { RenderHookData } from "../../src/utils/claude";

import { ANTIGRAVITY_TRANSCRIPT_FORMAT } from "../../src/agents/antigravity-transcript";
import { resumeLineOf } from "../../src/agents/launch";
const AGY = ANTIGRAVITY_AGENT_DEF;
const validateHookData = (hook: unknown) => validate(hook, AGY.hook);
const parsedOf = (hook: unknown, parentPid?: number) =>
  AGY.hook.parse(hook as Record<string, unknown>, parentPid);
const hookSectionsOf = (hook: unknown) => parsedOf(hook).sections;
// An Antigravity CLI sighting as the checkpoint makes it.
const agySighting = (
  hook: RenderHookData,
  id: SessionId,
  conversation: "started" | "pending",
  parentPid?: number,
) =>
  sightingOfHook(
    hook,
    AGY,
    { id, conversation, dataDir: undefined },
    parsedOf(hook, parentPid),
    undefined,
    undefined,
    parentPid,
  );
// A pane's screen with no colour in it.
const plain = (inMode: boolean, screen: string[]): PaneSnapshot => ({
  inMode,
  screen,
  styledScreen: screen,
});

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
      output_style: { name: "default" },
    });
    expect(data).not.toBeNull();
    // A key only Claude Code sends is not Antigravity's either.
    expect(report.unknownTopLevelFields).toEqual(["brand_new_agy_field", "output_style"]);
  });

  // A null model is none chosen yet, from any agent; a model an agent names
  // has both strings.
  test("a null model is admitted, and a named one needs both strings", () => {
    const claudeHook = (model: unknown) =>
      validate(
        {
          session_id: "claude-1",
          transcript_path: "/work/t.jsonl",
          cwd: "/work",
          model,
          workspace: { current_dir: "/work", project_dir: "/work" },
        },
        CLAUDE_CODE_AGENT.hook,
      ).report;
    expect(claudeHook(null).missingRequired).toEqual([]);
    expect(claudeHook({ id: "claude-opus-4-8" }).missingRequired).toEqual([
      "model.display_name",
    ]);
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

  // A session with no model chosen yet is in no quota family, so neither
  // family's bucket stands in for its limit.
  test("shows no quota for a session with no model", () => {
    const sections = hookSectionsOf({ ...ACTIVE_AGY_HOOK, model: null });
    expect(sections.fiveHour).toEqual(ABSENT);
    expect(sections.sevenDay).toEqual(ABSENT);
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

  test("a model family with no bucket of its own has no limit, never another family's", () => {
    const { "gemini-5h": _5h, "gemini-weekly": _weekly, ...thirdParty } =
      ACTIVE_AGY_HOOK.quota;
    const sections = hookSectionsOf({ ...ACTIVE_AGY_HOOK, quota: thirdParty });
    expect(sections.fiveHour).toEqual(ABSENT);
    expect(sections.sevenDay).toEqual(ABSENT);
  });

  test.each([
    ["a reset_time that is no timestamp", { reset_time: "2026-13-01T00:00:00Z" }],
    ["a remaining_fraction past 1", { remaining_fraction: 1.5 }],
  ])("a bucket with %s is the hook's failure, not an absent limit", (_, bad) => {
    const sections = hookSectionsOf({
      ...ACTIVE_AGY_HOOK,
      quota: {
        ...ACTIVE_AGY_HOOK.quota,
        "gemini-5h": { ...ACTIVE_AGY_HOOK.quota["gemini-5h"], ...bad },
      },
    });
    expect(sections.fiveHour.kind).toBe("failed");
    expect(hookSectionsError(sections)).not.toBeNull();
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
  test("extracts agent, effort, sessionName, activity, width and pid while stripping private email", () => {
    const withCustomProfile = {
      ...ACTIVE_AGY_HOOK,
      agent: { name: "my-custom-profile" },
    } as unknown as RenderHookData;
    // A payload naming a custom agent profile is still Antigravity CLI's.
    expect(agentForHook(withCustomProfile as never)).toEqual({ kind: "chosen", agent: AGY, by: "profile" });
    const sighting = agySighting(withCustomProfile, CONV_ID, "started", 7777);
    expect(sighting.agent).toBe("antigravity");
    expect(sighting.pid).toBe(7777);
    expect(sighting.model).toEqual({
      id: "gemini-4-neon",
      displayName: "Gemini 4 Neon",
    });
    expect(sighting.facts?.effortLevel).toBe("high");
    expect(sighting.facts?.sessionName).toBe("Integrate Antigravity CLI");
    expect(sighting.facts?.activity).toBe("busy");
    expect(sighting.facts?.terminalWidth).toBe(180);
    // The facts are the one source: the raw spellings are not passed through.
    expect(sighting.fields?.terminal_width).toBeUndefined();
    // Private PII fields (email) are stripped at the sighting boundary.
    expect(sighting.fields?.email).toBeUndefined();
  });

  test("an empty session name or effort is none, so the next spelling of it is read", () => {
    const blank = {
      ...ACTIVE_AGY_HOOK,
      session_name: "",
      effort: { level: "" },
    } as unknown as RenderHookData;
    const sighting = agySighting(blank, CONV_ID, "started", 7777);
    expect(sighting.facts?.sessionName).toBe("Integrate Antigravity CLI");
    expect(sighting.facts?.effortLevel).toBe("high");
  });

  test("a tick before any conversation is its process's session, with no model", () => {
    const startup = STARTUP_AGY_HOOK as unknown as RenderHookData;
    expect(parsedOf(STARTUP_AGY_HOOK, 8888).identity).toEqual(
      ok({ rawId: "antigravity-pending-8888", conversation: "pending" }),
    );
    const sighting = agySighting(startup, CONV_ID, "pending", 8888);
    expect(sighting.agent).toBe("antigravity");
    expect(sighting.conversation).toBe("pending");
    expect(sighting.model).toBeUndefined();
    expect(sighting.pid).toBe(8888);
  });

  test("a tick before any conversation with no process to name it is refused", () => {
    expect(parsedOf(STARTUP_AGY_HOOK, undefined).identity).toEqual(
      failed(expect.stringContaining("before any conversation"), "parse"),
    );
  });

  test("a conversation's tick is that conversation", () => {
    expect(parsedOf(ACTIVE_AGY_HOOK, 8888).identity).toEqual(
      ok({ rawId: CONV_ID, conversation: "started" }),
    );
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
    const parsedUser = lineOf(userLine, ANTIGRAVITY_TRANSCRIPT_FORMAT);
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
    expect(lineOf(sysLine, ANTIGRAVITY_TRANSCRIPT_FORMAT)).toMatchObject({
      kind: "entry",
      entry: { kind: "harness" },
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
    const parsedPlanner = lineOf(plannerLine, ANTIGRAVITY_TRANSCRIPT_FORMAT);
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
    expect(lineOf(backgroundedGeneric, ANTIGRAVITY_TRANSCRIPT_FORMAT)).toMatchObject({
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
    expect(lineOf(doneGeneric, ANTIGRAVITY_TRANSCRIPT_FORMAT)).toMatchObject({
      kind: "entry",
      entry: {
        kind: "tool-result",
        activity: { finished: ["agy-step-4"] },
      },
    });
  });
});

// The shapes below are the ones Antigravity CLI writes: in its transcripts a
// planner step's K tool calls are answered by the K GENERIC steps that follow
// it, and a planner step the person interrupts is written CANCELED, followed
// by their next prompt, with no result for its calls.
describe("Antigravity CLI tool calls and their results", () => {
  const step = (fields: Record<string, unknown>) =>
    lineOf(
      JSON.stringify({ created_at: "2026-12-11T10:00:00.000Z", ...fields }),
      ANTIGRAVITY_TRANSCRIPT_FORMAT,
    );
  const activityOf = (read: ReturnType<typeof step>) =>
    read.kind === "entry" ? read.entry.activity : undefined;

  test("the results that follow a planner step close exactly the calls it started", () => {
    const planner = step({
      step_index: 40,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      tool_calls: [
        { name: "read_file", args: { Path: "/a" } },
        { name: "run_command", args: { CommandLine: "pnpm test" } },
      ],
    });
    const started = activityOf(planner)?.started?.map((call) => call.id);
    const finished = [41, 42].flatMap(
      (stepIndex) =>
        activityOf(step({ step_index: stepIndex, type: "GENERIC", status: "DONE" }))
          ?.finished ?? [],
    );
    expect(started).toEqual(["agy-step-41", "agy-step-42"]);
    expect(finished).toEqual(started);
  });

  test("a planner step the person cancelled starts no call, its calls having never run", () => {
    const cancelled = step({
      step_index: 622,
      type: "PLANNER_RESPONSE",
      status: "CANCELED",
      model: "gemini-4-neon",
      tool_calls: [
        { name: "write_file", args: { Path: "/a", Content: "x" } },
        {
          name: "update_steps",
          args: { steps: JSON.stringify([{ title: "Write", status: "in_progress" }]) },
        },
      ],
    });
    expect(cancelled).toMatchObject({ kind: "entry", entry: { kind: "response" } });
    expect(activityOf(cancelled)).toBeUndefined();
    expect(step({ step_index: 623, type: "USER_INPUT", status: "DONE", content: "stop" }))
      .toMatchObject({ kind: "entry", entry: { kind: "prompt" } });
  });
});

describe("Antigravity CLI transcript steps it cannot read", () => {
  const planner = (fields: Record<string, unknown>) =>
    lineOf(
      JSON.stringify({
        step_index: 7,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-11T10:00:05.000Z",
        input_tokens: 10,
        ...fields,
      }),
      ANTIGRAVITY_TRANSCRIPT_FORMAT,
    );

  // A dropped step is reported by the fold that meets it; a step read with a
  // call or a plan quietly missing would draw activity that never happened.
  test.each([
    ["tool_calls that are no list", { tool_calls: { name: "read_file" } }, "has tool_calls that are no list"],
    ["a tool call that is not an object", { tool_calls: ["read_file"] }, "has a tool call with no name"],
    ["a tool call named by an empty string", { tool_calls: [{ name: "" }] }, "has a tool call with no name"],
    ["update_steps with no arguments", { tool_calls: [{ name: "update_steps" }] }, "has an update_steps call with no arguments"],
    ["update_steps steps that are not JSON", { tool_calls: [{ name: "update_steps", args: { steps: "[{" } }] }, "has update_steps steps that are not JSON"],
    ["update_steps steps that are no list", { tool_calls: [{ name: "update_steps", args: { steps: { title: "x" } } }] }, "has update_steps steps that are no list"],
    ["a step whose title is empty", { tool_calls: [{ name: "update_steps", args: { steps: [{ title: "", status: "done" }] } }] }, "has an update_steps step with no title"],
  ])("%s drops the step with its reason", (_name, fields, reason) => {
    expect(planner(fields)).toEqual({ kind: "dropped", reason });
  });

  test("an empty model is no model, and a step with no tool calls ends its turn", () => {
    const read = planner({ model: "" });
    if (read.kind !== "entry") throw new Error(`step not read: ${JSON.stringify(read)}`);
    expect(read.entry.message.model).toBeUndefined();
    expect(read.entry.message.stopReason).toBe("end_turn");
    expect(read.entry.activity).toBeUndefined();
  });
});

describe("Antigravity CLI resume and prompt detection", () => {
  const resume = (
    conversation: "started" | "pending",
    dataDir?: string,
  ) =>
    resumeLineOf(AGY, {
      sessionId: CONV_ID,
      conversation,
      ...(dataDir !== undefined && { dataDir }),
      workspace: { projectDir: "/work/cc-candybar", addedDirs: ["/work/other"] },
    });
  test("resumes a conversation with agy --resume, and starts agy afresh before one", () => {
    expect(resume("started")).toBe(
      `cd /work/cc-candybar && env -u ANTIGRAVITY_APP_DATA_DIR agy --resume ${CONV_ID} --add-dir /work/other`,
    );
    expect(resume("pending")).toBe(
      "cd /work/cc-candybar && env -u ANTIGRAVITY_APP_DATA_DIR agy --add-dir /work/other",
    );
  });

  test("carries the session's app data directory, started or resumed", () => {
    expect(resume("started", "/opt/agy")).toBe(
      `cd /work/cc-candybar && ANTIGRAVITY_APP_DATA_DIR=/opt/agy agy --resume ${CONV_ID} --add-dir /work/other`,
    );
    expect(resume("pending", "/opt/agy")).toBe(
      "cd /work/cc-candybar && ANTIGRAVITY_APP_DATA_DIR=/opt/agy agy --add-dir /work/other",
    );
  });

  test("promptState detects Antigravity empty, placeholder, draft, picker, and in-mode screens", () => {
    const rule = "─".repeat(50);
    const esc = String.fromCharCode(0x1b);

    // Empty bare prompt
    expect(
      promptState(
        plain(false, ["output", rule, "> ", rule, "status"]),
        ANTIGRAVITY_PROMPT_DRIVER,
      ),
    ).toEqual({ kind: "ready" });

    // Colored placeholder text in styledScreen -> ready (not a draft). The
    // rows are captured from a live agy pane (`tmux capture-pane -e`).
    const placeholderStyled = `${esc}[38;2;122;162;247m>${esc}[39m ${esc}[38;2;126;134;173mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)${esc}[39m`;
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
    const draftStyled = `${esc}[38;2;122;162;247m>${esc}[39m half typed thought`;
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
        plain(false, [
          "Select model:",
          "> Gemini 4 Neon",
          "  Claude Sonnet 4.6",
        ]),
        ANTIGRAVITY_PROMPT_DRIVER,
      ),
    ).toEqual({ kind: "no-prompt" });

    // Copy mode
    expect(
      promptState(plain(true, [rule, "> ", rule]), ANTIGRAVITY_PROMPT_DRIVER),
    ).toEqual({ kind: "in-mode" });
  });
});

describe("The agent of a payload", () => {
  test("is the one whose profile it matches, else the one it names, else Claude Code, and says which", () => {
    expect(agentForHook({ session_id: "c1" })).toEqual({ kind: "chosen", agent: CLAUDE_CODE_AGENT, by: "default" });
    expect(agentForHook({ product: "antigravity" })).toEqual({ kind: "chosen", agent: AGY, by: "profile" });
    expect(agentForHook({ feeder: { name: "muse", pid: 10 } })).toEqual({
      kind: "chosen",
      agent: MUSE_AGENT_DEF,
      by: "profile",
    });
    // Claude Code's own `agent` field names a persona, never a feeder.
    expect(agentForHook({ agent: { name: "muse" } })).toEqual({
      kind: "chosen",
      agent: CLAUDE_CODE_AGENT,
      by: "default",
    });
    // A feeder no definition is registered for is its own agent: it takes
    // menu actions only and names its own process.
    expect(agentForHook({ feeder: { name: "codex", pid: 20 } })).toMatchObject({
      kind: "chosen",
      agent: {
        id: "codex",
        client: { kind: "feeder" },
        actions: { kind: "menu" },
        launch: null,
      },
      by: "named",
    });
  });

  // A feeder's id is read downstream as its definition, so one naming a
  // registered agent whose profile did not claim the payload is refused.
  test("is refused when a feeder names a registered agent that is not its own", () => {
    expect(agentForHook({ feeder: { name: "claude-code" } })).toEqual({
      kind: "refused",
      reason: expect.stringContaining("names Claude Code"),
    });
  });

  // Claude Code never sends the marker, so a marker that names no feeder is
  // a broken feeder, never a Claude Code session.
  test.each([[{ pid: 7 }], [{ name: "" }], ["muse"], [null]])(
    "is refused when the feeder marker %j names no feeder",
    (feeder) => {
      expect(agentForHook({ feeder })).toEqual({
        kind: "refused",
        reason: "field 'feeder.name' is not a feeder's name",
      });
    },
  );

  test("is the same definition when looked up again by its id", () => {
    expect(agentOf("antigravity")).toBe(AGY);
    expect(agentOf("claude-code")).toBe(CLAUDE_CODE_AGENT);
    expect(agentOf("codex").id).toBe("codex");
  });

  test("types into a pane with its own prompt driver", () => {
    expect(AGY.actions).toMatchObject({
      kind: "pane",
      driver: ANTIGRAVITY_PROMPT_DRIVER,
      attachRelaunch: false,
    });
    expect(MUSE_AGENT_DEF.actions).toEqual({ kind: "menu" });
  });
});
