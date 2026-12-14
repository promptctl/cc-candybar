// [LAW:one-source-of-truth][LAW:single-enforcer] The single shared registry of
// coding agents supported by cc-candybar. Core modules look up behavior here
// instead of branching on agent names.

import type { PromptDriver } from "../claude-input/prompt-screen.js";
import { ANTIGRAVITY_AGENT_DEF } from "./antigravity.js";
import { CLAUDE_CODE_AGENT } from "./claude-code.js";
import { MUSE_AGENT_DEF, externalFeederDefinition } from "./muse.js";
import type { AgentDefinition } from "./types.js";

// Specific matchers precede the default fallback (Claude Code).
export const REGISTERED_AGENTS: readonly AgentDefinition[] = [
  ANTIGRAVITY_AGENT_DEF,
  MUSE_AGENT_DEF,
  CLAUDE_CODE_AGENT,
];

export const DEFAULT_AGENT: AgentDefinition = CLAUDE_CODE_AGENT;

const BY_ID: ReadonlyMap<string, AgentDefinition> = new Map(
  REGISTERED_AGENTS.map((agent) => [agent.id, agent]),
);

// [LAW:one-source-of-truth] Union of every registered agent's private PII hook
// fields, enforced once at sighting passthrough and recording privacy.
export const PRIVATE_HOOK_FIELDS: ReadonlySet<string> = new Set(
  REGISTERED_AGENTS.flatMap((agent) => [...agent.hook.privateFields]),
);

// [LAW:one-source-of-truth] Session ID environment variables across all
// registered agents, in priority order (`cc-candybar <renderer>`).
export const SESSION_ENV_VARS: readonly string[] = [
  CLAUDE_CODE_AGENT.sessionEnvVar!,
  ...REGISTERED_AGENTS.flatMap((agent) =>
    agent.sessionEnvVar !== undefined &&
    agent.sessionEnvVar !== CLAUDE_CODE_AGENT.sessionEnvVar
      ? [agent.sessionEnvVar]
      : [],
  ),
];

function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

// [LAW:single-enforcer] Resolve the AgentDefinition for a raw statusLine/hook
// payload once at the boundary:
//   1. Registered agent whose `hook.match` recognizes the payload.
//   2. Any third-party feeder that names itself via `agent.name`.
//   3. Default fallback (Claude Code).
export function agentForHook(raw: unknown): AgentDefinition {
  const obj = asRecord(raw);
  for (const agent of REGISTERED_AGENTS) {
    if (agent.hook.match(obj)) return agent;
  }
  const rawAgent = obj.agent as { name?: unknown } | undefined;
  if (typeof rawAgent?.name === "string" && rawAgent.name !== "") {
    return BY_ID.get(rawAgent.name) ?? externalFeederDefinition(rawAgent.name);
  }
  return DEFAULT_AGENT;
}

export function agentById(id: string | undefined): AgentDefinition | undefined {
  return id === undefined ? undefined : BY_ID.get(id);
}

export function promptDriverFor(
  agentId: string | undefined,
): PromptDriver | undefined {
  return agentById(agentId)?.prompt;
}
