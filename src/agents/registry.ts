// [LAW:one-source-of-truth][LAW:single-enforcer] The coding agents cc-candybar
// supports. The render checkpoint resolves a payload's agent here once; every
// later reader resolves the sighting's agent id through `agentOf`, which
// answers the same definition the checkpoint chose.

import { ANTIGRAVITY_AGENT_DEF } from "./antigravity.js";
import { CLAUDE_CODE_AGENT } from "./claude-code.js";
import { launchableOf } from "./launch.js";
import {
  FEEDER_MARKER,
  MUSE_AGENT_DEF,
  selfNamedFeederDefinition,
  feederOf,
} from "./muse.js";
import type { AgentDefinition, LaunchableAgent } from "./types.js";

// [LAW:types-are-the-program] Each registered agent under its own id, which
// the type holds equal to its definition's: a table keyed by the registered
// ids (install's) must then name every agent, and only these. Listed in the
// order their profiles are asked, Claude Code's last since it claims none.
const REGISTERED = {
  [ANTIGRAVITY_AGENT_DEF.id]: ANTIGRAVITY_AGENT_DEF,
  [MUSE_AGENT_DEF.id]: MUSE_AGENT_DEF,
  [CLAUDE_CODE_AGENT.id]: CLAUDE_CODE_AGENT,
} as const;
REGISTERED satisfies {
  readonly [Id in keyof typeof REGISTERED]: AgentDefinition<Id>;
};

export type RegisteredAgentId = keyof typeof REGISTERED;

export const REGISTERED_AGENTS: readonly AgentDefinition[] =
  Object.values(REGISTERED);

declare const STARTABLE: unique symbol;
// [LAW:parse-dont-validate] The id of an agent `cc-candybar launch` can
// start, minted only by the registry below: whoever holds one holds an agent
// whose definition says how to start it, with nothing left to check.
export type StartableAgentId = string & { readonly [STARTABLE]: true };

export interface StartableAgent {
  readonly id: StartableAgentId;
  readonly definition: AgentDefinition<RegisteredAgentId>;
  readonly launchable: LaunchableAgent;
}

// [LAW:one-source-of-truth] The agents `cc-candybar launch` can start: those
// whose definition says how (launchableOf), in the registry's order.
export const STARTABLE_AGENTS: readonly StartableAgent[] = Object.values(
  REGISTERED,
).flatMap((definition) => {
  const launchable = launchableOf(definition);
  return launchable === null
    ? []
    : [{ id: definition.id as StartableAgentId, definition, launchable }];
});

export const STARTABLE_AGENT_IDS: readonly StartableAgentId[] =
  STARTABLE_AGENTS.map(({ id }) => id);

const STARTABLE_BY_ID: ReadonlyMap<string, StartableAgent> = new Map(
  STARTABLE_AGENTS.map((agent) => [agent.id, agent]),
);

// [LAW:parse-dont-validate] The one parse of a name as an agent candybar can
// start, for every border it crosses (the config, the wire, the command
// line): the agent, or undefined for a name that is none.
export const startableAgentOf = (id: string): StartableAgent | undefined =>
  STARTABLE_BY_ID.get(id);

export const notStartable = (id: string): string =>
  `${JSON.stringify(id)} is no agent candybar can start; one of ${STARTABLE_AGENT_IDS.join(", ")}`;

const BY_ID: ReadonlyMap<string, AgentDefinition> = new Map(
  REGISTERED_AGENTS.map((agent) => [agent.id, agent]),
);

// [LAW:one-source-of-truth] Session id environment variables of every
// registered agent (`cc-candybar <renderer>`).
export const SESSION_ENV_VARS: readonly string[] = REGISTERED_AGENTS.flatMap(
  ({ sessionVariables: { sessionId } }) =>
    sessionId === null ? [] : [sessionId],
);

// [LAW:one-source-of-truth] The variables a running agent of any registered
// kind leaves in what it spawns that an agent started afresh from it must
// not inherit: those naming its session and project, and those that change
// how a new agent runs (spawnedVariables).
export const AGENT_SPAWN_VARIABLES: readonly string[] =
  REGISTERED_AGENTS.flatMap(
    ({ spawnedVariables, sessionVariables: { sessionId, projectDir } }) => [
      ...spawnedVariables,
      ...[sessionId, projectDir].flatMap((name) =>
        name === null ? [] : [name],
      ),
    ],
  );

// How a payload's agent was chosen: a registered profile matched it, a
// feeder named itself, or it carried neither and is Claude Code's, the
// statusline host that sends no marker of its own.
export type AgentChosenBy = "profile" | "named" | "default";

// [LAW:types-are-the-program] The payload's agent, or why it has none: a
// feeder marker that names no feeder, or names a registered agent whose
// profile did not claim the payload (read downstream as that agent), is
// refused.
export type AgentChoice =
  | {
      readonly kind: "chosen";
      readonly agent: AgentDefinition;
      readonly by: AgentChosenBy;
    }
  | { readonly kind: "refused"; readonly reason: string };

// [LAW:nothing-unseen] Which agent a payload is, and why: the render record
// carries both, so a payload that fell to Claude Code because its own marker
// changed reads differently from one that is Claude Code's.
export function agentForHook(raw: Record<string, unknown>): AgentChoice {
  const matched = REGISTERED_AGENTS.find((agent) => agent.hook.match(raw));
  if (matched !== undefined)
    return { kind: "chosen", agent: matched, by: "profile" };
  // Claude Code never sends the feeder marker, so only its absence is Claude
  // Code's; a marker that names no feeder is a broken feeder, refused.
  if (!(FEEDER_MARKER in raw))
    return { kind: "chosen", agent: CLAUDE_CODE_AGENT, by: "default" };
  const { name } = feederOf(raw);
  if (typeof name !== "string" || name === "")
    return {
      kind: "refused",
      reason: "field 'feeder.name' is not a feeder's name",
    };
  const registered = BY_ID.get(name);
  return registered === undefined
    ? { kind: "chosen", agent: selfNamedFeederDefinition(name), by: "named" }
    : {
        kind: "refused",
        reason: `field 'feeder.name' names ${registered.displayName}, whose own payload this is not`,
      };
}

// [LAW:one-source-of-truth] Total: a registered id is its definition; any
// other id is a feeder that named itself, whose definition is built from its
// name alone, exactly as the checkpoint built it.
export function agentOf(id: string): AgentDefinition {
  return BY_ID.get(id) ?? selfNamedFeederDefinition(id);
}
