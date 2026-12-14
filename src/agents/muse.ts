// [LAW:one-type-per-behavior] Muse, and any third-party feeder
// (docs/feeder-authoring.md), delivers through the statusline client with
// `agent: { name, pid }` in Claude Code's hook shape, writing Claude Code's
// transcript dialect. One feeder process relays many sessions, so each
// session's process is the one the payload names.

import { ABSENT } from "../utils/outcome.js";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../utils/transcript-line.js";
import {
  CLAUDE_STATUSLINE_RESERVE,
  KNOWN_CLAUDE_TOP_LEVEL,
  claudeIdentityOf,
  extractClaudeHookFacts,
  parseClaudeHookSections,
} from "./claude-code.js";
import type { AgentDefinition } from "./types.js";

export const MUSE_AGENT_ID = "muse";

const NO_PRIVATE_FIELDS: ReadonlySet<string> = new Set();

export function externalFeederDefinition(
  id: string,
  displayName = id,
): AgentDefinition {
  return {
    id,
    displayName,
    sessionEnvVar: null,
    statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
    client: { kind: "feeder" },
    hook: {
      match: (raw) =>
        (raw.agent as { name?: unknown } | undefined)?.name === id,
      knownTopLevelFields: KNOWN_CLAUDE_TOP_LEVEL,
      privateFields: NO_PRIVATE_FIELDS,
      modelMayBeNull: false,
      identityOf: claudeIdentityOf,
      parseSections: (raw) =>
        parseClaudeHookSections(raw, `${displayName}'s hook data`),
      extractFacts: extractClaudeHookFacts,
    },
    // Menu actions only: typing into a feeder's pane waits for a prompt
    // driver proven against that agent's input.
    actions: { kind: "menu" },
    dataDirOf: () => undefined,
    transcripts: {
      format: CLAUDE_TRANSCRIPT_FORMAT,
      resolvePath: (reported) => reported,
      // A feeder names no transcript tree, so `today` is absent for its
      // sessions, never a zero.
      today: () => ABSENT,
    },
    autoCompactSettings: () => null,
    processRecordDir: () => null,
    contextWindow: null,
    resume: null,
  };
}

export const MUSE_AGENT_DEF: AgentDefinition = externalFeederDefinition(
  MUSE_AGENT_ID,
  "Muse",
);
