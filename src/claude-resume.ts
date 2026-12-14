// [LAW:one-source-of-truth][LAW:dataflow-not-control-flow] The shell command
// that resumes a session, dispatched through the agent's registered
// `AgentDefinition.resumeCommand` (`src/agents/registry.ts`).

import { DEFAULT_AGENT, agentById } from "./agents/registry.js";
import type { AgentWorkspace } from "./agents/types.js";

export function resumeCommand(
  workspace: AgentWorkspace,
  sessionId: string,
  configDir: string | undefined,
  agent?: string,
): string {
  return (agentById(agent) ?? DEFAULT_AGENT).resumeCommand(
    workspace,
    sessionId,
    configDir,
  );
}
