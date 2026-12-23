// [LAW:one-source-of-truth][LAW:locality-or-seam] Claude Code's pluggable
// AgentDefinition. Claude Code is an equal consumer of the same AgentDefinition
// contract as Muse and Antigravity CLI, never a privileged branch in core code.

import path from "path-browserify";
import {
  CLAUDE_STATUSLINE_INSET,
  type StatuslineFooter,
} from "../render/statusline-geometry.js";
import {
  CLAUDE_CONFIG_DIR_ENV,
  claudeConfigDir,
  claudeSettingsPath,
} from "../claude-settings.js";
import { ok } from "../utils/outcome.js";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../utils/transcript-line.js";
import { CLAUDE_PROMPT_DRIVER } from "../claude-input/prompt-screen.js";
import { CLAUDE_RELAUNCH } from "./claude-code-relaunch.js";
import {
  readContextWindow,
  readCostMetrics,
  readRateWindow,
  readTotalCost,
  readingOf,
  within,
  type HookSections,
} from "./hook-readers.js";
import type {
  AgentDefinition,
  LaunchableAgent,
  AgentScalarFacts,
  DiscoveredTranscript,
  ParsedHook,
  SessionIdentity,
  TodayTarget,
  TranscriptListing,
} from "./types.js";

export const CLAUDE_CODE_AGENT_ID = "claude-code";
export const CLAUDE_CODE_SESSION_ENV = "CLAUDE_CODE_SESSION_ID";

// Top-level keys Anthropic sends (plus hook_event_name, which cc-candybar adds).
// Adding a new field here suppresses the "unknown field" log for it,
// and lets a shared recording hold it (src/daemon/recording-privacy.ts), so
// add only a field known to carry nothing of the user's environment.
export const KNOWN_CLAUDE_TOP_LEVEL: ReadonlySet<string> = new Set([
  "hook_event_name", // cc-candybar internal
  "session_id",
  "session_name",
  "transcript_path",
  "cwd",
  "model",
  "workspace",
  "version",
  "output_style",
  "cost",
  "context_window",
  "exceeds_200k_tokens",
  "effort",
  "thinking",
  "rate_limits",
  "vim",
  "agent",
  "worktree",
]);

const NO_PRIVATE_FIELDS: ReadonlySet<string> = new Set();

function parseClaudeHookSections(
  hook: unknown,
  label = "Claude Code's hook data",
): HookSections {
  return {
    totalCostUsd: readingOf(hook, within("cost", readTotalCost), label),
    costMetrics: readingOf(hook, within("cost", readCostMetrics), label),
    contextWindow: readingOf(
      hook,
      within("context_window", readContextWindow),
      label,
    ),
    fiveHour: readingOf(
      hook,
      within("rate_limits", within("five_hour", readRateWindow)),
      label,
    ),
    sevenDay: readingOf(
      hook,
      within("rate_limits", within("seven_day", readRateWindow)),
      label,
    ),
  };
}

function extractClaudeHookFacts(
  raw: Record<string, unknown>,
): AgentScalarFacts {
  const effort = raw.effort as { level?: unknown } | undefined;
  const effortLevel =
    typeof effort?.level === "string" ? effort.level : undefined;
  const sessionName =
    typeof raw.session_name === "string" ? raw.session_name : undefined;
  return {
    ...(effortLevel !== undefined && { effortLevel }),
    ...(sessionName !== undefined && { sessionName }),
  };
}

// Claude Code's session id is the hook's own; it has no pre-conversation tick.
function claudeIdentityOf(raw: Record<string, unknown>) {
  return ok<SessionIdentity>({
    rawId: raw.session_id,
    conversation: "started",
  });
}

// Claude Code's hook, and a feeder's, which speaks it: `label` names the
// payload in a section's failure.
export function parseClaudeHook(
  raw: Record<string, unknown>,
  label?: string,
): ParsedHook {
  return {
    identity: claudeIdentityOf(raw),
    pid: undefined,
    sections: parseClaudeHookSections(raw, label),
    facts: extractClaudeHookFacts(raw),
  };
}

// The Claude Code directories a session's transcripts can live under: the one
// its environment names, or both defaults (a default that does not exist
// lists as nothing).
function claudeDirs(configDir: string | undefined, home: string): string[] {
  return configDir !== undefined
    ? [configDir]
    : [path.join(home, ".config", "claude"), path.join(home, ".claude")];
}

const transcriptExtension = ".jsonl";
const projectsUnder = (dir: string) => path.join(dir, "projects");

async function* projectDirectories(
  roots: readonly string[],
  fs: TranscriptListing,
) {
  for (const root of roots) {
    for (const project of (await fs.readdir(root)) ?? []) {
      if (project.isDirectory) yield path.join(root, project.name);
    }
  }
}

// [LAW:one-source-of-truth] Claude Code chooses the project directory name.
// For a known ID, probe that filename without enumerating past sessions.
export async function findClaudeTranscript(
  dir: string,
  id: string,
  fs: TranscriptListing,
  isFile: (file: string) => Promise<boolean>,
): Promise<string | undefined> {
  for await (const project of projectDirectories([projectsUnder(dir)], fs)) {
    const file = path.join(project, id + transcriptExtension);
    if (await isFile(file)) return file;
  }
  return undefined;
}

// The transcripts under Claude Code directories: `projects/<project>/<id>.jsonl`.
export function claudeTodayTarget(dirs: readonly string[]): TodayTarget {
  const roots = dirs.map(projectsUnder);
  return {
    key: `claude\0${dirs.join("\0")}`,
    label: dirs.join(","),
    roots: roots.map((root) => root + path.sep),
    format: CLAUDE_TRANSCRIPT_FORMAT,
    transcripts: async (fs: TranscriptListing) => {
      const found: DiscoveredTranscript[] = [];
      for await (const project of projectDirectories(roots, fs)) {
        for (const file of (await fs.readdir(project)) ?? []) {
          if (file.isDirectory || !file.name.endsWith(transcriptExtension))
            continue;
          found.push({
            rawSessionId: file.name.slice(0, -transcriptExtension.length),
            path: path.join(project, file.name),
          });
        }
      }
      return found;
    },
  };
}

// @info Claude Code prints each statusline row inset two columns on each side
// and cuts the row at what is left, ending it in "…", so a row drawn wider
// loses its right end: a full-width row's scrollbar column first. The reserve
// is both margins, NOT a right-side overlay budget: the version, autoupdate
// and "Remote Control" hints render on their own right-aligned lines below
// the bar and never overlap a statusline row. Measured against Claude Code
// 2.1.332; re-measure if Claude Code's gutter changes.
export const CLAUDE_STATUSLINE_RESERVE = 2 * CLAUDE_STATUSLINE_INSET;

// Claude Code's footer is `floor(rows / 2) − 1` rows of its terminal, and it is
// taken to clip the footer's bottom past that (no capture backs this yet, see
// .claude/memory/frames-and-lanes.md). The prompt box (3 rows) and the hint
// line share the footer with the statusline, so of half the terminal the
// statusline goes without the footer's one row and theirs. A statusline
// command is not told whether Claude Code runs fullscreen, and outside
// fullscreen its footer has more room, so the fullscreen account bounds both
// modes. Measured against Claude Code 2.1.332.
export const CLAUDE_STATUSLINE_FOOTER: StatuslineFooter = {
  divisor: 2,
  kept: 1 + 3 + 1,
};

export const CLAUDE_CODE_AGENT: AgentDefinition<typeof CLAUDE_CODE_AGENT_ID> &
  LaunchableAgent = {
  id: CLAUDE_CODE_AGENT_ID,
  displayName: "Claude Code",
  sessionVariables: {
    sessionId: CLAUDE_CODE_SESSION_ENV,
    projectDir: "CLAUDE_PROJECT_DIR",
    dataDir: CLAUDE_CONFIG_DIR_ENV,
  },
  // A process Claude Code spawns inherits BUN_BE_BUN (which makes the binary
  // plain Bun), CLAUDECODE (which marks a nested session), and
  // CLAUDE_CODE_CHILD_SESSION (which disables transcript saving).
  spawnedVariables: ["BUN_BE_BUN", "CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION"],
  statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
  statuslineFooter: CLAUDE_STATUSLINE_FOOTER,
  client: { kind: "child" },
  hook: {
    // A payload no other profile claims and that names no agent is Claude
    // Code's (src/agents/registry.ts), so this profile claims none itself.
    match: () => false,
    knownTopLevelFields: KNOWN_CLAUDE_TOP_LEVEL,
    privateFields: NO_PRIVATE_FIELDS,
    parse: (raw) => parseClaudeHook(raw),
  },
  actions: { kind: "pane", driver: CLAUDE_PROMPT_DRIVER },
  // The host derives the client's `claudeConfigDir` hint from the same
  // environment, so the hint is this agent's data directory.
  dataDirOf: (_env, hints) => hints.claudeConfigDir,
  transcripts: {
    format: CLAUDE_TRANSCRIPT_FORMAT,
    resolvePath: (reported) => reported,
    today: (configDir, home) =>
      ok(claudeTodayTarget(claudeDirs(configDir, home))),
  },
  autoCompactSettings: (configDir, home) =>
    claudeSettingsPath(claudeConfigDir(configDir, home)),
  processRecordDir: (configDir, home) =>
    path.join(claudeConfigDir(configDir, home), "sessions"),
  // [LAW:one-source-of-truth] Claude Code reports the real size for the active
  // model in `context_window.context_window_size` (1M for the [1m] variants,
  // 200k otherwise); this is the floor for clients old enough to omit
  // `context_window` entirely, never a per-model table.
  contextWindow: 200_000,
  // `--resume` looks the session up among the transcripts of the directory
  // it was launched in, under the configuration directory it runs with, and
  // does not restore the session's `--add-dir` directories. `--session-id`
  // starts a session under the id candybar chose, which must be a UUID.
  launch: {
    program: "claude",
    env: [],
    startArgs: [],
    resumeArgs: ["--resume"],
    addDirFlag: "--add-dir",
    birth: {
      by: "candybar",
      idArgs: ["--session-id"],
      idPattern: "^[\\da-fA-F]{8}(?:-[\\da-fA-F]{4}){3}-[\\da-fA-F]{12}$",
      relaunch: CLAUDE_RELAUNCH,
    },
  },
};
