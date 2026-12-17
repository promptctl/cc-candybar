// The sections of Claude Code's hook the program reads, as the render
// checkpoint parses them once: what each reader is handed, and what the bar
// and the stats say of them.

import { hookSectionsError } from "../../src/daemon/foundations/hook-sections";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { rateLimitsSeen } from "../../src/daemon/foundations/sightings";
import { ABSENT, failed, ok } from "../../src/utils/outcome";

const hookSectionsOf = (hook: Record<string, unknown>) =>
  CLAUDE_CODE_AGENT.hook.parse(hook as Record<string, unknown>, undefined).sections;

const WINDOW = { used_percentage: 63, resets_at: 1_800_000_000 };
const COST = {
  total_cost_usd: 0.39,
  total_duration_ms: 930_000,
  total_api_duration_ms: 4_200,
  total_lines_added: 512,
  total_lines_removed: 88,
};
const CONTEXT = {
  context_window_size: 200_000,
  used_percentage: 24,
  remaining_percentage: 76,
  current_usage: {
    input_tokens: 2_000,
    cache_creation_input_tokens: 6_000,
    cache_read_input_tokens: 40_000,
  },
};

describe("the hook's sections", () => {
  it("reads each section Claude Code sent", () => {
    const sections = hookSectionsOf({
      cost: COST,
      context_window: CONTEXT,
      rate_limits: { five_hour: WINDOW, seven_day: WINDOW },
    });
    const { total_cost_usd, ...metrics } = COST;
    expect(sections).toEqual({
      totalCostUsd: ok(total_cost_usd),
      costMetrics: ok(metrics),
      contextWindow: ok(CONTEXT),
      fiveHour: ok(WINDOW),
      sevenDay: ok(WINDOW),
    });
    expect(hookSectionsError(sections)).toBeNull();
  });

  // Not every API response carries rate limits, so Claude Code sends the
  // section, or a window of it, as null: that is no window, never a failure.
  it.each([
    ["left out", {}],
    ["null", { cost: null, context_window: null, rate_limits: null }],
    ["null windows", { rate_limits: { five_hour: null, seven_day: null } }],
  ])("reads a section %s as absent", (_, hook) => {
    const sections = hookSectionsOf(hook);
    expect(Object.values(sections)).toEqual(Array(5).fill(ABSENT));
    expect(hookSectionsError(sections)).toBeNull();
  });

  it("reads the percentages and usage Claude Code sends as null", () => {
    const window = {
      context_window_size: 1_000_000,
      used_percentage: null,
      remaining_percentage: null,
      current_usage: null,
    };
    expect(hookSectionsOf({ context_window: window }).contextWindow).toEqual(
      ok(window),
    );
  });

  // Claude Code sent the window and its usage before it sent percentages.
  it("reads the window of a Claude Code before 2.1.6, which leaves out its percentages", () => {
    const { used_percentage, remaining_percentage, ...older } = CONTEXT;
    expect(hookSectionsOf({ context_window: older }).contextWindow).toEqual(
      ok(older),
    );
  });

  // Each reader is handed what it reads, so a field one does not read never
  // fails another.
  it("fails one rate-limit window alone, naming its field", () => {
    const sections = hookSectionsOf({
      rate_limits: {
        five_hour: { ...WINDOW, resets_at: "soon" },
        seven_day: WINDOW,
      },
    });
    const reason =
      'Claude Code\'s hook data: rate_limits.five_hour.resets_at: expected a finite number, found string "soon"';
    expect(sections.fiveHour).toEqual(failed(reason, "parse"));
    expect(sections.sevenDay).toEqual(ok(WINDOW));
    expect(hookSectionsError(sections)).toBe(reason);
  });

  it("reads the cost's dollars when a duration is not the shape documented", () => {
    const sections = hookSectionsOf({
      cost: { ...COST, total_duration_ms: null },
    });
    expect(sections.totalCostUsd).toEqual(ok(0.39));
    expect(sections.costMetrics.kind).toBe("failed");
  });

  it("says a section two readings failed on once", () => {
    const sections = hookSectionsOf({ cost: "free" });
    expect(sections.totalCostUsd).toEqual(sections.costMetrics);
    expect(hookSectionsError(sections)).toBe(
      'Claude Code\'s hook data: cost: expected an object, found string "free"',
    );
  });
});

describe("what a render says of its rate-limit windows", () => {
  const unanswered = { ...CONTEXT, current_usage: null };
  it.each([
    ["carried", { rate_limits: { five_hour: WINDOW, seven_day: null } }],
    ["failed", { rate_limits: { five_hour: WINDOW, seven_day: "full" } }],
    ["unanswered", { context_window: unanswered, rate_limits: null }],
    ["missing", { context_window: CONTEXT, rate_limits: null }],
    ["missing", {}],
  ])("%s", (seen, hook) => {
    expect(rateLimitsSeen(hookSectionsOf(hook))).toBe(seen);
  });
});
