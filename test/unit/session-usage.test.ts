// The session's usage as the renderer composes it: the hook's reported cost
// over the transcript's priced totals (`usageOver`).

import { usageOver } from "../../src/segments/session";
import type { ClaudeHookData } from "../../src/utils/claude";
import { PENDING, failed, ok } from "../../src/utils/outcome";
import { checkedHook, statusHook } from "../../scripts/lib/hook-data";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";

const FOLD = { calculatedCost: 0.03, unpriced: 2, tokens: 30, tokenBreakdown: null };

// The hook's cost in USD, as the checkpoint parsed it from the hook.
const hook = (cost?: ClaudeHookData["cost"]) =>
  checkedHook({
    ...statusHook("s", "/tmp", "/tmp/s.jsonl"),
    ...(cost !== undefined && { cost }),
  }).sections.totalCostUsd;

describe("usageOver", () => {
  it("answers the hook's total_cost_usd over the priced transcript total, leaving nothing out", () => {
    const cost = {
      total_cost_usd: 0.99,
      total_duration_ms: 0,
      total_api_duration_ms: 0,
      total_lines_added: 0,
      total_lines_removed: 0,
    };
    expect(usageOver(ok(FOLD), hook(cost))).toEqual(
      ok({ cost: 0.99, unpriced: 0, tokens: 30 }),
    );
  });

  it("answers the priced transcript total and what it leaves out when the hook omits cost", () => {
    expect(usageOver(ok(FOLD), hook())).toEqual(
      ok({ cost: 0.03, unpriced: 2, tokens: 30 }),
    );
  });

  it("answers an empty session's nulls, which the payload drops", () => {
    const empty = { calculatedCost: null, unpriced: 0, tokens: null, tokenBreakdown: null };
    expect(usageOver(ok(empty), hook())).toEqual(
      ok({ cost: null, unpriced: 0, tokens: null }),
    );
  });

  // A cost that is not the shape Claude Code documents is the reading's
  // failure, never the priced total in its place, and the failure names the
  // field.
  it("fails on a cost the checkpoint could not read, naming the field", () => {
    const sent = CLAUDE_CODE_AGENT.hook.parse({ cost: { total_cost_usd: "0.99" } }, undefined).sections;
    expect(usageOver(ok(FOLD), sent.totalCostUsd)).toEqual(
      failed(
        'Claude Code\'s hook data: cost.total_cost_usd: expected a finite number, found string "0.99"',
        "parse",
      ),
    );
  });

  // The hook carries the cost alone, so a composed answer over a fold not
  // read would claim the session has no tokens.
  it("carries a fold not answered or failed as it stands", () => {
    expect(usageOver(PENDING, hook())).toEqual(PENDING);
    const failure = failed("unreadable", "read");
    expect(usageOver(failure, hook())).toBe(failure);
  });
});
