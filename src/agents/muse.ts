// [LAW:one-type-per-behavior] Muse, and any third-party feeder
// (docs/feeder-authoring.md), delivers through the statusline client in
// Claude Code's hook shape with `feeder: { name, pid }` beside it, writing
// Claude Code's transcript dialect. The marker is a key Claude Code never
// sends: its own `agent` names the persona a Claude Code session runs as.
// One feeder process relays many sessions, so each session's process is the
// one the payload names.

import path from "path-browserify";

import { ABSENT } from "../utils/outcome.js";
import { sanitizePid } from "../daemon/foundations/protocol.js";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../utils/transcript-line.js";
import {
  CLAUDE_STATUSLINE_FOOTER,
  CLAUDE_STATUSLINE_RESERVE,
  KNOWN_CLAUDE_TOP_LEVEL,
  parseClaudeHook,
} from "./claude-code.js";
import type { AgentDefinition, AgentLaunch, ShippedFeeder } from "./types.js";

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

// An agent whose sessions reach the bar through a feeder: how candybar
// starts it (null for an agent no definition says how to start), the feeder
// candybar ships for it (null for one that names itself), and the data
// directory its environment names.
export function externalFeederDefinition<Id extends string>(
  id: Id,
  displayName: string,
  launch: AgentLaunch | null,
  shipped: ShippedFeeder | null,
  dataDirOf: AgentDefinition["dataDirOf"],
): AgentDefinition<Id> {
  return {
    id,
    displayName,
    // A feeder's own shells carry no variable of cc-candybar's choosing.
    sessionVariables: { sessionId: null, projectDir: null, dataDir: null },
    spawnedVariables: [],
    statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
    statuslineFooter: CLAUDE_STATUSLINE_FOOTER,
    client: { kind: "feeder", shipped },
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
    dataDirOf,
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

// A feeder that names itself in its payload: candybar knows nothing of it
// but its name, so it neither starts nor ships one, and knows no data
// directory of its agent's.
export const selfNamedFeederDefinition = (name: string): AgentDefinition =>
  externalFeederDefinition(name, name, null, null, () => undefined);

// The id candybar's Muse plugin is installed under, which names the
// directory Muse gives it inside Muse's data directory.
export const MUSE_PLUGIN_ID = "cc-candybar";

// [LAW:one-source-of-truth] Muse's data directory, absolute, default
// included: `$XDG_DATA_HOME/muse`, else `~/.local/share/muse` (checked live
// on Muse 1.5.1: its hooks' MUSE_PLUGIN_DATA_DIR sits under it). A relative
// XDG_DATA_HOME is ignored, as the XDG Base Directory spec has it, so every
// starter resolves one environment to one directory, wherever it runs.
// Undefined only for an environment that names no home, where Muse would not
// know it either.
export function museDataDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string;
export function museDataDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string | undefined,
): string | undefined;
export function museDataDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string | undefined,
): string | undefined {
  const xdg = env.XDG_DATA_HOME;
  const base =
    xdg !== undefined && path.isAbsolute(xdg)
      ? xdg
      : home === undefined
        ? undefined
        : path.join(home, ".local", "share");
  return base === undefined ? undefined : path.join(base, "muse");
}

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value === "" ? undefined : value;

// Where Muse puts a plugin's own data, under its data directory (checked live
// on Muse 1.5.1: MUSE_PLUGIN_DATA_DIR is `<data dir>/plugins/data/<plugin
// name>`, the name the plugin's manifest gives).
const PLUGIN_DATA = path.join("plugins", "data", MUSE_PLUGIN_ID);

// The feeder candybar ships for Muse. Its place is the directory Muse gives
// candybar's plugin inside Muse's data directory.
export const MUSE_FEEDER: ShippedFeeder = {
  command: "muse-feed",
  placeOf: (dataDir) => path.join(dataDir, PLUGIN_DATA),
  dataDirOfPlace: (place) => {
    const normal = path.normalize(place);
    return path.isAbsolute(normal) &&
      normal.endsWith(`${path.sep}${PLUGIN_DATA}`)
      ? normal.slice(0, -PLUGIN_DATA.length - 1)
      : null;
  },
};

// [LAW:locality-or-seam] Muse is an external feeder whose launch facts are
// stated here, in its one definition. `muse` with no arguments opens its
// TUI, and `muse resume <session-uuid>` continues a session. It takes no
// added directories and no session id at start: it mints its session's id
// itself, so its session is the one its reports name. candybar ships its
// feeder, `muse-feed`, whose place is the directory Muse gives candybar's
// plugin: the hook Muse runs names it, and so does the data directory a
// launch starts Muse under.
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
  MUSE_FEEDER,
  (env) => museDataDir(env, nonEmpty(env.HOME)),
);
