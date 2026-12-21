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
import type { AgentDefinition, AgentLaunch } from "./types.js";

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

// An agent whose sessions reach the bar through a feeder, how candybar
// starts the agent (null for one no definition says how to start), and the
// subcommand that runs the feeder candybar ships for it (null for a feeder
// that names itself, which candybar never starts).
export function externalFeederDefinition<Id extends string>(
  id: Id,
  displayName: string = id,
  launch: AgentLaunch | null = null,
  feederCommand: string | null = null,
): AgentDefinition<Id> {
  return {
    id,
    displayName,
    // A feeder's own shells carry no variable of cc-candybar's choosing.
    sessionVariables: { sessionId: null, projectDir: null, dataDir: null },
    spawnedVariables: [],
    statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
    client: { kind: "feeder", command: feederCommand },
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
    launch,
  };
}

// [LAW:one-source-of-truth] The subcommand that runs Muse's feeder: the
// definition names it and the command table registers it under this name.
export const MUSE_FEED_COMMAND = "muse-feed";

// [LAW:locality-or-seam] Muse is an external feeder whose launch facts are
// stated here, in its one definition. `muse` with no arguments opens its
// TUI, and `muse resume <session-uuid>` continues a session. It takes no
// added directories and no session id at start: it mints its session's id
// itself, so its session is the one its reports name.
export const MUSE_AGENT_DEF = externalFeederDefinition(
  MUSE_AGENT_ID,
  "Muse",
  {
    program: "muse",
    env: [],
    startArgs: [],
    resumeArgs: ["resume"],
    addDirFlag: null,
    birth: { by: "agent" },
  },
  MUSE_FEED_COMMAND,
);
