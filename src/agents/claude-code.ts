// [LAW:one-source-of-truth][LAW:locality-or-seam] Claude Code's pluggable
// AgentDefinition. Claude Code is an equal consumer of the same AgentDefinition
// contract as Muse and Antigravity CLI, never a privileged branch in core code.

import path from "path-browserify";
import {
  CLAUDE_CONFIG_DIR_ENV,
  claudeConfigDir,
  claudeSettingsPath,
} from "../claude-settings.js";
import { ok } from "../utils/outcome.js";
import { CLAUDE_TRANSCRIPT_FORMAT } from "../utils/transcript-line.js";
import type { AgentCommand } from "../agent-command.js";
import { CLAUDE_PROMPT_DRIVER } from "../claude-input/prompt-screen.js";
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
  AgentLaunch,
  AgentScalarFacts,
  AgentWorkspace,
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

// [LAW:one-source-of-truth] The command that starts Claude Code, built from the
// facts its `--resume` depends on: it looks the session up among the
// transcripts of the directory it was launched in (the hook's project_dir)
// under the configuration directory it runs with — so a session started under
// CLAUDE_CONFIG_DIR is found only under the same one — and it does not restore
// the session's `--add-dir` directories, so each one the hook reports in
// added_dirs is passed again. `configDir` absent means the
// default directory, and the command sets nothing.
function claudeCommand(
  workspace: AgentWorkspace,
  configDir: string | undefined,
  resume: readonly string[],
): AgentCommand {
  return {
    dir: workspace.project_dir,
    env: configDir === undefined ? [] : [[CLAUDE_CONFIG_DIR_ENV, configDir]],
    program: "claude",
    args: [
      ...resume,
      ...workspace.added_dirs.flatMap((dir) => ["--add-dir", dir]),
    ],
  };
}

const CLAUDE_LAUNCH: AgentLaunch = {
  start: (workspace, configDir) => claudeCommand(workspace, configDir, []),
  resume: (workspace, conversation, configDir) =>
    claudeCommand(workspace, configDir, ["--resume", conversation]),
};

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

// The transcripts under Claude Code directories: `projects/<project>/<id>.jsonl`.
export function claudeTodayTarget(dirs: readonly string[]): TodayTarget {
  return {
    key: `claude\0${dirs.join("\0")}`,
    label: dirs.join(","),
    roots: dirs.map((dir) => path.join(dir, "projects") + path.sep),
    format: CLAUDE_TRANSCRIPT_FORMAT,
    transcripts: async (fs: TranscriptListing) => {
      const found: DiscoveredTranscript[] = [];
      for (const dir of dirs) {
        const projectsDir = path.join(dir, "projects");
        for (const project of (await fs.readdir(projectsDir)) ?? []) {
          if (!project.isDirectory) continue;
          const projectDir = path.join(projectsDir, project.name);
          for (const file of (await fs.readdir(projectDir)) ?? []) {
            if (file.isDirectory || !file.name.endsWith(".jsonl")) continue;
            found.push({
              rawSessionId: file.name.slice(0, -".jsonl".length),
              path: path.join(projectDir, file.name),
            });
          }
        }
      }
      return found;
    },
  };
}

// @info Claude Code prints each statusline row inset by a fixed left margin,
// so a row rendered at the full raw column count would be shifted right past
// the terminal edge and soft-wrap its trailing cells. The reserve is exactly
// that left margin — NOT a right-side overlay budget: the version,
// autoupdate and "Remote Control" hints render on their own right-aligned
// lines below the bar and never overlap a statusline row. Verified
// empirically against a live Claude Code statusline; re-measure if Claude
// Code's gutter changes.
export const CLAUDE_STATUSLINE_RESERVE = 2;

export const CLAUDE_CODE_AGENT: AgentDefinition<typeof CLAUDE_CODE_AGENT_ID> = {
  id: CLAUDE_CODE_AGENT_ID,
  displayName: "Claude Code",
  sessionVariables: {
    sessionId: CLAUDE_CODE_SESSION_ENV,
    projectDir: "CLAUDE_PROJECT_DIR",
    dataDir: CLAUDE_CONFIG_DIR_ENV,
  },
  statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
  client: { kind: "child" },
  hook: {
    // A payload no other profile claims and that names no agent is Claude
    // Code's (src/agents/registry.ts), so this profile claims none itself.
    match: () => false,
    knownTopLevelFields: KNOWN_CLAUDE_TOP_LEVEL,
    privateFields: NO_PRIVATE_FIELDS,
    parse: (raw) => parseClaudeHook(raw),
  },
  actions: { kind: "pane", driver: CLAUDE_PROMPT_DRIVER, attachRelaunch: true },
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
  launch: CLAUDE_LAUNCH,
};
