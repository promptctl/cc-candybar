// [LAW:one-type-per-behavior] Muse, and any third-party feeder
// (docs/feeder-authoring.md), delivers through the statusline client in
// Claude Code's hook shape with `feeder: { name, pid }` beside it, writing
// Claude Code's transcript dialect. The marker is a key Claude Code never
// sends: its own `agent` names the persona a Claude Code session runs as.
// One feeder process relays many sessions, so each session's process is the
// one the payload names.

import { ABSENT } from "../utils/outcome.js";
import { sanitizePid } from "../daemon/foundations/protocol.js";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../utils/transcript-line.js";
import {
  CLAUDE_STATUSLINE_RESERVE,
  KNOWN_CLAUDE_TOP_LEVEL,
  parseClaudeHook,
} from "./claude-code.js";
import type { AgentDefinition } from "./types.js";

export const MUSE_AGENT_ID = "muse";

const NO_PRIVATE_FIELDS: ReadonlySet<string> = new Set();

// The top-level key a feeder names itself under.
export const FEEDER_MARKER = "feeder";

const KNOWN_FEEDER_TOP_LEVEL: ReadonlySet<string> = new Set([
  ...KNOWN_CLAUDE_TOP_LEVEL,
  FEEDER_MARKER,
]);

// The feeder a payload's marker names, as it wrote it.
export function feederOf(raw: Record<string, unknown>): {
  readonly name: unknown;
  readonly pid: unknown;
} {
  const marker = raw[FEEDER_MARKER] as
    | { name?: unknown; pid?: unknown }
    | undefined;
  return { name: marker?.name, pid: marker?.pid };
}

export function externalFeederDefinition<Id extends string>(
  id: Id,
  displayName: string = id,
): AgentDefinition<Id> {
  return {
    id,
    displayName,
    // A feeder's own shells carry no variable of cc-candybar's choosing.
    sessionVariables: { sessionId: null, projectDir: null, dataDir: null },
    spawnedVariables: [],
    statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
    client: { kind: "feeder" },
    hook: {
      match: (raw) => feederOf(raw).name === id,
      knownTopLevelFields: KNOWN_FEEDER_TOP_LEVEL,
      privateFields: NO_PRIVATE_FIELDS,
      parse: (raw) => ({
        ...parseClaudeHook(raw, `${displayName}'s hook data`),
        pid: sanitizePid(feederOf(raw).pid),
      }),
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
    launch: null,
  };
}

export const MUSE_AGENT_DEF = externalFeederDefinition(MUSE_AGENT_ID, "Muse");
