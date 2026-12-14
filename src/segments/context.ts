import type { HookContextWindow } from "../utils/claude.js";
import { ok, type Outcome, type Reading } from "../utils/outcome.js";

// [LAW:types-are-the-program] A session's context: the tokens it holds, and
// their share of a window when one is known. An agent that states no window
// and has none of its own has tokens and no share, never a share of another
// agent's window.
export interface ContextInfo {
  totalTokens: number;
  window: ContextShare | null;
}

export interface ContextShare {
  // Used / remaining percentages. Sourced from Claude's native
  // context_window.used_percentage / remaining_percentage when present; a
  // plain token-ratio is the only fallback (no auto-compact buffer guess).
  percentage: number;
  contextLeftPercentage: number;
  maxTokens: number;
}

// [LAW:one-source-of-truth] The context-window size is NEVER guessed from the
// model name: the hook's `context_window.context_window_size` is the single
// authority, and an agent's own fallback (AgentDefinition.contextWindow)
// stands in only where its hook states none.

// Token-ratio percentages — the fallback ONLY. Used when Claude doesn't
// report used_percentage / remaining_percentage natively (transcript path,
// or a native window whose percentages are still null pre-first-call). No
// auto-compact buffer: that was a hardcoded guess at Claude's threshold and
// a soft second source; the native remaining_percentage is authoritative.
function ratioPercentages(
  totalTokens: number,
  contextLimit: number,
): Pick<ContextShare, "percentage" | "contextLeftPercentage"> {
  const percentage = Math.min(
    100,
    Math.max(0, Math.round((totalTokens / contextLimit) * 100)),
  );
  return { percentage, contextLeftPercentage: Math.max(0, 100 - percentage) };
}

// Context info from native Claude Code context_window data (preferred), which
// Claude Code 2.0.70+ sends with its current_usage field.
function contextFromWindow(cw: HookContextWindow): ContextInfo | null {
  const currentUsage = cw.current_usage;
  if (!currentUsage) return null;

  // [LAW:no-defensive-null-guards] context_window_size is a required `number`
  // of the parsed window. No `|| default` — that would mask a malformed
  // payload as 200k.
  const contextLimit = cw.context_window_size;
  const totalTokens =
    currentUsage.input_tokens +
    currentUsage.cache_creation_input_tokens +
    currentUsage.cache_read_input_tokens;

  // [LAW:one-source-of-truth] Claude's reported used/remaining percentages
  // are authoritative; the token-ratio is only a floor for the window whose
  // percentages are still null (pre-first-call). remaining_percentage is NOT
  // recomputed from a local buffer — it measures real headroom to the limit.
  const ratio = ratioPercentages(totalTokens, contextLimit);
  return {
    totalTokens,
    window: {
      maxTokens: contextLimit,
      percentage:
        cw.used_percentage != null
          ? Math.round(cw.used_percentage)
          : ratio.percentage,
      contextLeftPercentage:
        cw.remaining_percentage != null
          ? Math.round(cw.remaining_percentage)
          : ratio.contextLeftPercentage,
    },
  };
}

// [LAW:one-source-of-truth] The session's context as the renderer composes
// it: the native window the request carried, else the transcript's tokens
// against the window size the hook reports, else against the agent's own
// fallback window, else with no share of a window. The native answer stands
// whatever the fold says, pending or failed, since the fold is only its
// fallback.
export function contextOver(
  tokens: Reading<number>,
  window: Outcome<HookContextWindow>,
  agentWindow: number | null,
): Reading<ContextInfo> {
  if (window.kind === "failed") return window;
  const native = window.kind === "ok" ? contextFromWindow(window.value) : null;
  if (native !== null) return ok(native);
  if (tokens.kind !== "ok") return tokens;
  // [LAW:one-source-of-truth] current_usage can be null (pre-first-call or
  // post-/compact) while context_window_size is still present and
  // authoritative — prefer it here too, and only fall to the agent's own
  // window when the client omits context_window entirely.
  const contextLimit =
    window.kind === "ok" ? window.value.context_window_size : agentWindow;
  return ok({
    totalTokens: tokens.value,
    window:
      contextLimit === null
        ? null
        : {
            maxTokens: contextLimit,
            ...ratioPercentages(tokens.value, contextLimit),
          },
  });
}
