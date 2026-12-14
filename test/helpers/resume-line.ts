import { shellCommandLine } from "../../src/agent-command";
import { resumeCommandOf } from "../../src/agents/launch";
import type { AgentLaunch, AgentWorkspace } from "../../src/agents/types";

// The shell line the bar's `⎘ resume` copies for a session of the agent
// `launch` starts, or null when the bar offers none.
export function resumeLineOf(
  launch: AgentLaunch | null,
  workspace: AgentWorkspace,
  conversation: string | null,
  dataDir: string | undefined,
): string | null {
  const command = resumeCommandOf(launch, workspace, conversation, dataDir);
  return command === null ? null : shellCommandLine(command);
}
