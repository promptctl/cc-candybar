// Contract tests for the session's context: the window size is authoritatively
// Claude Code's `context_window.context_window_size` — never guessed from the
// model name — and the transcript's fold is only the fallback the renderer
// lays the hook over (`contextOver`). These lock that in, including the
// 1M-context variants where a hardcoded 200k would report wildly wrong "left"
// percentages.

import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { appendFileSync, mkdtempSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ContextProvider } from "../../src/daemon/cache/context-provider";
import { contextOver } from "../../src/segments/context";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { failed, ok, PENDING } from "../../src/utils/outcome";
import type { ClaudeHookData } from "../../src/utils/claude";
import type { HookContextWindow } from "../../src/utils/claude";
import type { Outcome } from "../../src/utils/outcome";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { checkedHook, statusHook } from "../../scripts/lib/hook-data";
import { mainChain, transcriptRecords } from "../helpers/transcript-records";
import { transcriptWindows } from "../helpers/transcript-windows";

import { claudeTranscript } from "../helpers/transcript-windows";
// The hook's context window, as the checkpoint parsed it from the hook.
function hookWindow(
  overrides: Partial<ClaudeHookData> = {},
): Outcome<HookContextWindow> {
  return checkedHook({
    ...statusHook("s", "/tmp", "/tmp/none.jsonl"),
    model: { id: "claude-opus-4-8", display_name: "Claude Opus 4.8" },
    ...overrides,
  }).sections.contextWindow;
}

describe("the context window's sourcing", () => {

  it("uses context_window_size from the hook data (1M model), not a 200k guess", async () => {
    const window = hookWindow({
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: null,
        remaining_percentage: null,
        current_usage: {
          input_tokens: 168_912,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    });
    const outcome = contextOver(PENDING, window, CLAUDE_CODE_AGENT.contextWindow);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    // 168,912 of a 1M window is ~17% used → ~83% left. A 200k limit would have
    // reported 0% left (the bug).
    expect(outcome.value.window?.maxTokens).toBe(1_000_000);
    expect(outcome.value.window?.contextLeftPercentage).toBeGreaterThan(80);
  });

  it("uses native used_percentage and remaining_percentage verbatim, not a local buffer calc", async () => {
    const window = hookWindow({
      context_window: {
        context_window_size: 1_000_000,
        // Deliberately NOT 100 - used: proves we pass Claude's numbers through
        // rather than deriving "left" from a (size - 33k) computation, which
        // would yield a different value.
        used_percentage: 42,
        remaining_percentage: 58,
        current_usage: {
          input_tokens: 100_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    });
    const outcome = contextOver(PENDING, window, CLAUDE_CODE_AGENT.contextWindow);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.value.window?.percentage).toBe(42);
    expect(outcome.value.window?.contextLeftPercentage).toBe(58);
  });

  it("falls back to a plain token-ratio (no auto-compact buffer) when native percentages are null", async () => {
    const window = hookWindow({
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: null,
        remaining_percentage: null,
        current_usage: {
          input_tokens: 200_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    });
    const outcome = contextOver(PENDING, window, CLAUDE_CODE_AGENT.contextWindow);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    // 200k / 1M = 20% used → 80% left, with NO 33k buffer skew.
    expect(outcome.value.window?.percentage).toBe(20);
    expect(outcome.value.window?.contextLeftPercentage).toBe(80);
  });

  it("falls back to context_window_size even when current_usage is null", () => {
    // current_usage null ⇒ no native answer ⇒ the transcript's tokens, whose
    // window size must still come from the hook data, not the floor.
    const window = hookWindow({
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: null,
        remaining_percentage: null,
        current_usage: null,
      },
    });
    const outcome = contextOver(ok(168_912), window, CLAUDE_CODE_AGENT.contextWindow);
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.value.window?.maxTokens).toBe(1_000_000);
  });

  it("answers the native window whatever the transcript's fold says", () => {
    const window = hookWindow({
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: 10,
        remaining_percentage: 90,
        current_usage: {
          input_tokens: 100_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    });
    const native = contextOver(ok(5), window, CLAUDE_CODE_AGENT.contextWindow);
    expect(contextOver(PENDING, window, CLAUDE_CODE_AGENT.contextWindow)).toEqual(native);
    expect(contextOver(failed("unreadable", "read"), window, CLAUDE_CODE_AGENT.contextWindow)).toEqual(native);
  });

  it("is the fold's own answer while it has no tokens and the hook no window", () => {
    expect(contextOver(PENDING, hookWindow(), CLAUDE_CODE_AGENT.contextWindow)).toEqual(
      PENDING,
    );
  });
});

// The transcript fallback is a fold (brandon-unfiled-3248.bfnj): the newest
// main-chain usage entry, kept per session and extended by what is appended.
describe("ContextProvider transcript fallback", () => {
  // One finished response on `chain`, holding `tokens` of fresh input.
  const entryOn = (
    chain: ReturnType<typeof transcriptRecords>,
    tokens: number,
  ) =>
    chain.assistant({
      at: new Date("2026-05-31T00:00:00.000Z"),
      id: `msg-${tokens}`,
      requestId: `req-${tokens}`,
      model: "claude-opus-4-8",
      usage: {
        input_tokens: tokens,
        cache_read_input_tokens: 10,
        cache_creation_input_tokens: 5,
      },
      stopReason: "end_turn",
      content: [],
    });
  const entry = (tokens: number) => entryOn(mainChain, tokens);
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cc-ctx-fb-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reads the newest main-chain usage entry, skipping sidechains", async () => {
    const t = join(dir, "t.jsonl");
    writeFileSync(t, entry(1000) + entry(2000) + entryOn(transcriptRecords({ isSidechain: true, sessionId: "fb" }), 9999));
    const tokens = await new ContextProvider({ windows: transcriptWindows(), ledger: new RefreshLedger(), clock: systemTimekeeper }).refresh(sessionIdOf("fb"), claudeTranscript(t), "change");
    expect(tokens).toEqual(ok(2015));
    // With no window from the hook, Claude Code's ratio is against its own
    // 200k floor.
    expect(contextOver(tokens, hookWindow(), CLAUDE_CODE_AGENT.contextWindow)).toEqual({
      kind: "ok",
      value: {
        totalTokens: 2015,
        window: { maxTokens: 200_000, percentage: 1, contextLeftPercentage: 99 },
      },
    });
    // An agent with no window of its own has the tokens and no share of one,
    // never a share of Claude Code's.
    expect(contextOver(tokens, hookWindow(), null)).toEqual({
      kind: "ok",
      value: { totalTokens: 2015, window: null },
    });
  });

  it("is absent for a transcript with no usage-bearing entry", async () => {
    const t = join(dir, "t.jsonl");
    writeFileSync(t, mainChain.user({ at: new Date("2026-05-31T00:00:00.000Z"), content: "go" }));
    const outcome = await new ContextProvider({ windows: transcriptWindows(), ledger: new RefreshLedger(), clock: systemTimekeeper }).refresh(sessionIdOf("fb"), claudeTranscript(t), "change");
    expect(outcome.kind).toBe("absent");
  });

  it("follows an append through the incremental fold", async () => {
    const t = join(dir, "t.jsonl");
    writeFileSync(t, entry(1000));
    const ledger = new RefreshLedger();
    const provider = new ContextProvider({ windows: transcriptWindows(), ledger, clock: systemTimekeeper });
    expect(await provider.refresh(sessionIdOf("fb"), claudeTranscript(t), "change")).toEqual(ok(1015));

    appendFileSync(t, entry(50_000));
    utimesSync(t, Date.now() / 1000 + 5, Date.now() / 1000 + 5);
    expect(await provider.refresh(sessionIdOf("fb"), claudeTranscript(t), "change")).toEqual(ok(50_015));
    expect(ledger.snapshot()).toMatchObject([
      { name: "context", refreshes: { change: 2 } },
    ]);
    // A draw reads what the last refresh left.
    expect(provider.tokensOf(sessionIdOf("fb"))).toEqual(ok(50_015));
  });

  it("is failed when the transcript cannot be read", async () => {
    const outcome = await new ContextProvider({ windows: transcriptWindows(), ledger: new RefreshLedger(), clock: systemTimekeeper }).refresh(sessionIdOf("fb"), claudeTranscript(dir), "change");
    expect(outcome.kind).toBe("failed");
  });
});
