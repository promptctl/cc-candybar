import type { AgentCommand } from "../agent-command.js";
import type { AgentLaunch, AgentWorkspace } from "./types.js";

// [LAW:one-source-of-truth] The command that brings a session back: its
// conversation resumed, or the agent started afresh in its workspace when no
// conversation has started (`conversation` null); null for an agent that can
// do neither for it.
export function resumeCommandOf(
  launch: AgentLaunch | null,
  workspace: AgentWorkspace,
  conversation: string | null,
  dataDir: string | undefined,
): AgentCommand | null {
  if (launch === null) return null;
  if (conversation === null) return launch.start(workspace, dataDir);
  return launch.resume?.(workspace, conversation, dataDir) ?? null;
}
