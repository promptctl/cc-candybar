// [LAW:one-source-of-truth][LAW:single-enforcer] The coding agents cc-candybar
// supports. The render checkpoint resolves a payload's agent here once; every
// later reader resolves the sighting's agent id through `agentOf`, which
// answers the same definition the checkpoint chose.

import { ANTIGRAVITY_AGENT_DEF } from "./antigravity.js";
import { CLAUDE_CODE_AGENT } from "./claude-code.js";
import { MUSE_AGENT_DEF, externalFeederDefinition } from "./muse.js";
import type { PromptDriver } from "../claude-input/prompt-screen.js";
import type { AgentDefinition } from "./types.js";

const REGISTERED_AGENTS: readonly AgentDefinition[] = [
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
  (agent) => (agent.sessionEnvVar === null ? [] : [agent.sessionEnvVar]),
);

function namedAgent(raw: Record<string, unknown>): string | undefined {
  const name = (raw.agent as { name?: unknown } | undefined)?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

// Which agent a payload is: the one whose profile it matches, else the one
// it names, else Claude Code's, the statusline host that sends no marker of
// its own. The render event carries the answer.
export function agentForHook(raw: Record<string, unknown>): AgentDefinition {
  const named = namedAgent(raw);
  return (
    REGISTERED_AGENTS.find((agent) => agent.hook.match(raw)) ??
    (named === undefined ? CLAUDE_CODE_AGENT : agentOf(named))
  );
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
