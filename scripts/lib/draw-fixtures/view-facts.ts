import path from "node:path";
import { environmentHints } from "../../../src/client-hints";
import type { ClientHints } from "../../../src/daemon/foundations/protocol";
import type { ViewFacts } from "../../../src/renderer-interface/request-context";
import type { ClaudeHookData } from "../../../src/utils/claude";
import { checkedHook } from "../hook-data";

// The hook the view's client sends: session `sessionId` in `cwd`.
export const viewHook = (cwd: string, sessionId = "s1"): ClaudeHookData => ({
  hook_event_name: "Status",
  session_id: sessionId,
  transcript_path: path.join(cwd, `${sessionId}.jsonl`),
  cwd,
  model: { id: "m", display_name: "M" },
  workspace: { current_dir: cwd, project_dir: cwd, added_dirs: [] },
});

// The hints of a session whose environment sets nothing, as the host derives
// them: local, outside tmux, its terminal unnamed.
export const EMPTY_ENV_HINTS: ClientHints = environmentHints(
  { env: {}, home: "/" },
  "/",
);

// The request a view is opened with and declares at (brandon-unfiled-3248.
// 8ro6, step 4): session `sessionId` in `cwd`, its client reporting `hints`.
export function viewFacts(
  cwd: string,
  sessionId = "s1",
  hints: ClientHints = EMPTY_ENV_HINTS,
): ViewFacts {
  return {
    ...checkedHook(viewHook(cwd, sessionId)),
    cwd,
    hints,
  };
}
