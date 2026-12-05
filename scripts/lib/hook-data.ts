// The Status hook payload, shared by the tests that drive a bar and the
// benchmark. [LAW:one-source-of-truth] One fixture for what a tick carries, so
// a field the bar starts to read is added once.

import type { ClaudeHookData } from "../../src/utils/claude.js";
import type { ViewFacts } from "../../src/renderer-interface/request-context.js";
import { checkedHook as checkpointHook } from "../../src/daemon/render-checkpoint.js";
import { sessionIdOf } from "../../src/daemon/foundations/session-id.js";
import { hookSectionsOf } from "../../src/daemon/foundations/hook-sections.js";

export const BAR_SESSION_ID = "bar0a1b2-c3d4-4e5f-8a7b-8c9d0e1f2a3b";

// A hook as a renderer holds it: as the checkpoint passes it on, and the
// sections the renderer reads of that, as it takes the request.
export const checkedHook = (
  hook: ClaudeHookData,
): Pick<ViewFacts, "hookData" | "sections"> => {
  const hookData = checkpointHook(hook, sessionIdOf(hook.session_id), hook.cwd);
  return { hookData, sections: hookSectionsOf(hookData) };
};

// The fields every Status tick carries, for session `sessionId` in `cwd`. A
// test adds to it the blocks it reads, so a block it does not state is absent.
export function statusHook(
  sessionId: string,
  cwd: string,
  transcriptPath: string,
): ClaudeHookData {
  return {
    hook_event_name: "Status",
    session_id: sessionId,
    transcript_path: transcriptPath,
    cwd,
    model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
    workspace: { current_dir: cwd, project_dir: cwd, added_dirs: [] },
  };
}

// The Status hook Claude Code sends, with every field the bundled bar reads
// set, so each of its segments draws: context, cost, both rate-limit windows.
export function barHook(cwd: string, transcriptPath: string): ClaudeHookData {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    ...statusHook(BAR_SESSION_ID, cwd, transcriptPath),
    version: "2.1.0",
    cost: {
      total_cost_usd: 0.39,
      total_duration_ms: 930_000,
      total_api_duration_ms: 410_000,
      total_lines_added: 512,
      total_lines_removed: 88,
    },
    context_window: {
      context_window_size: 200_000,
      used_percentage: 24,
      remaining_percentage: 76,
      current_usage: {
        input_tokens: 2_000,
        cache_creation_input_tokens: 6_000,
        cache_read_input_tokens: 40_000,
      },
    },
    rate_limits: {
      five_hour: { used_percentage: 63, resets_at: nowSec + 2 * 3600 },
      seven_day: { used_percentage: 21, resets_at: nowSec + 5 * 86400 },
    },
  };
}
