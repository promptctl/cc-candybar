// [LAW:one-source-of-truth][LAW:single-enforcer] The coding agents cc-candybar
// supports. The render checkpoint resolves a payload's agent here once; every
// later reader resolves the sighting's agent id through `agentOf`, which
// answers the same definition the checkpoint chose.

import { ANTIGRAVITY_AGENT_DEF } from "./antigravity.js";
import { CLAUDE_CODE_AGENT } from "./claude-code.js";
import { MUSE_AGENT_DEF, externalFeederDefinition } from "./muse.js";
import type { PromptDriver } from "../claude-input/prompt-screen.js";
import type { AgentDefinition } from "./types.js";

export const REGISTERED_AGENTS: readonly AgentDefinition[] = [
  ANTIGRAVITY_AGENT_DEF,
  MUSE_AGENT_DEF,
  CLAUDE_CODE_AGENT,
];

const BY_ID: ReadonlyMap<string, AgentDefinition> = new Map(
  REGISTERED_AGENTS.map((agent) => [agent.id, agent]),
);

// [LAW:one-source-of-truth] Session id environment variables of every
// registered agent (`cc-candybar <renderer>`).
export const SESSION_ENV_VARS: readonly string[] = REGISTERED_AGENTS.flatMap(
  ({ sessionVariables: { sessionId } }) =>
    sessionId === null ? [] : [sessionId],
);

function namedAgent(raw: Record<string, unknown>): string | undefined {
  const name = (raw.agent as { name?: unknown } | undefined)?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

// How a payload's agent was chosen: a registered profile matched it, it named
// its agent, or it carried neither and is Claude Code's, the statusline host
// that sends no marker of its own.
export type AgentChosenBy = "profile" | "named" | "default";

export interface AgentChoice {
  readonly agent: AgentDefinition;
  readonly by: AgentChosenBy;
}

// [LAW:nothing-unseen] Which agent a payload is, and why: the render record
// carries both, so a payload that fell to Claude Code because its own marker
// changed reads differently from one that is Claude Code's.
export function agentForHook(raw: Record<string, unknown>): AgentChoice {
  const matched = REGISTERED_AGENTS.find((agent) => agent.hook.match(raw));
  if (matched !== undefined) return { agent: matched, by: "profile" };
  const named = namedAgent(raw);
  return named === undefined
    ? { agent: CLAUDE_CODE_AGENT, by: "default" }
    : { agent: agentOf(named), by: "named" };
}

// [LAW:one-source-of-truth] Total: a registered id is its definition; any
// other id is a feeder that named itself, whose definition is built from its
// name alone, exactly as the checkpoint built it.
export function agentOf(id: string): AgentDefinition {
  return BY_ID.get(id) ?? externalFeederDefinition(id);
}

// The prompt driver of an agent the renderer picker may relaunch under the
// attach launcher; null for one it may not.
export function relaunchDriverOf(id: string): PromptDriver | null {
  const { actions } = agentOf(id);
  return actions.kind === "pane" && actions.attachRelaunch
    ? actions.driver
    : null;
}
