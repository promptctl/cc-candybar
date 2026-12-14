// [LAW:one-source-of-truth][LAW:locality-or-seam] Muse's pluggable
// AgentDefinition, aligned on the exact same contract as Claude Code and
// Antigravity CLI. Muse's feeder (`src/muse-feed/`) watches Muse session logs
// and delivers payloads tagged `agent: { name: "muse", pid }`, with menu-only
// capabilities and explicit PID-based tmux pane confirmation.

import {
  CLAUDE_STATUSLINE_RESERVE,
  KNOWN_CLAUDE_TOP_LEVEL,
  claudeResumeCommand,
  extractClaudeHookFacts,
  parseClaudeHookSections,
} from "./claude-code.js";
import type { AgentDefinition } from "./types.js";

export const MUSE_AGENT_ID = "muse";

const NO_PRIVATE_FIELDS: ReadonlySet<string> = new Set();

function reportedAgentName(raw: Record<string, unknown>): string | undefined {
  const agent = raw.agent as { name?: unknown } | undefined;
  return typeof agent?.name === "string" && agent.name !== ""
    ? agent.name
    : undefined;
}

// [LAW:one-type-per-behavior] Generic external feeder profile shared by Muse
// and any third-party feeder (docs/feeder-authoring.md) that delivers through
// the statusline client with `agent: { name, pid }`.
export function externalFeederDefinition(
  id: string,
  displayName = id,
): AgentDefinition {
  return {
    id,
    displayName,
    statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
    // External feeders share one feeder process across sessions, so the
    // client's parent pid is the feeder's pid — never the agent's.
    usesParentPid: false,
    usesClaudeProcessRecord: false,
    supportsAttachRelaunch: false,
    hook: {
      match: (raw) => reportedAgentName(raw) === id,
      knownTopLevelFields: KNOWN_CLAUDE_TOP_LEVEL,
      privateFields: NO_PRIVATE_FIELDS,
      allowNullModel: false,
      sessionIdOf: (raw) => ({
        rawSessionId: raw.session_id,
        preConversation: false,
      }),
      parseSections: (raw) =>
        parseClaudeHookSections(raw, `${displayName}'s hook data`),
      extractFacts: extractClaudeHookFacts,
      capabilities: {
        // Menu actions only until the agent's pane input UI has a verified
        // PromptDriver.
        facts: ["sessionName"],
        actions: "menu",
      },
    },
    resumeCommand: claudeResumeCommand,
  };
}

export const MUSE_AGENT_DEF: AgentDefinition = externalFeederDefinition(
  MUSE_AGENT_ID,
  "Muse",
);
