// [LAW:locality-or-seam] The feeder candybar ships for each registered agent
// whose sessions a feeder relays. An agent's definition is shared with the
// renderer, which runs no feeder, so the feeder each one ships is stated
// here, keyed by the registered ids as install's rows are: the compiler asks
// for every agent's row, and nothing outside its row names the agent.

import { ANTIGRAVITY_AGENT_DEF } from "../agents/antigravity.js";
import { CLAUDE_CODE_AGENT } from "../agents/claude-code.js";
import { MUSE_AGENT_DEF } from "../agents/muse.js";
import type { RegisteredAgentId } from "../agents/registry.js";
import type { AgentDefinition } from "../agents/types.js";
import { museDataDir, museFeedPass } from "../muse-feed/index.js";
import type { ShippedFeeder } from "./types.js";

const SHIPPED: { readonly [Id in RegisteredAgentId]: ShippedFeeder | null } = {
  [ANTIGRAVITY_AGENT_DEF.id]: null,
  [MUSE_AGENT_DEF.id]: {
    command: "muse-feed",
    dataDir: museDataDir,
    pass: museFeedPass,
  },
  [CLAUDE_CODE_AGENT.id]: null,
};

const BY_ID: ReadonlyMap<string, ShippedFeeder | null> = new Map(
  Object.entries(SHIPPED),
);

// The feeder candybar ships for `agent`; null for one whose client is its
// own child, or a feeder that names itself, which candybar never starts.
export const shippedFeederOf = (agent: AgentDefinition): ShippedFeeder | null =>
  BY_ID.get(agent.id) ?? null;

export const SHIPPED_FEEDERS: readonly ShippedFeeder[] = Object.values(
  SHIPPED,
).flatMap((shipped) => (shipped === null ? [] : [shipped]));
