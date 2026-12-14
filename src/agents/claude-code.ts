// [LAW:one-source-of-truth][LAW:locality-or-seam] Claude Code's pluggable
// AgentDefinition. Claude Code is an equal consumer of the same AgentDefinition
// contract as Muse and Antigravity CLI, never a privileged branch in core code.

import { CLAUDE_CONFIG_DIR_ENV } from "../claude-settings.js";
import { claudeCommandLine } from "../claude-command-line.js";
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
  AgentWorkspace,
  SightingFacts,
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

export function parseClaudeHookSections(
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

export function extractClaudeHookFacts(
  raw: Record<string, unknown>,
): Pick<SightingFacts, "effortLevel" | "sessionName" | "activity"> {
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

export function claudeResumeCommand(
  workspace: AgentWorkspace,
  sessionId: string,
  configDir: string | undefined,
): string {
  const added = workspace.added_dirs.flatMap((dir) => ["--add-dir", dir]);
  return claudeCommandLine({
    dir: workspace.project_dir,
    env: configDir === undefined ? [] : [[CLAUDE_CONFIG_DIR_ENV, configDir]],
    program: "claude",
    args: ["--resume", sessionId, ...added],
  });
}

// Claude Code indents each statusline row by a 2-column left gutter.
export const CLAUDE_STATUSLINE_RESERVE = 2;

export const CLAUDE_CODE_AGENT: AgentDefinition = {
  id: CLAUDE_CODE_AGENT_ID,
  displayName: "Claude Code",
  sessionEnvVar: CLAUDE_CODE_SESSION_ENV,
  statuslineReserve: CLAUDE_STATUSLINE_RESERVE,
  usesParentPid: true,
  usesClaudeProcessRecord: true,
  supportsAttachRelaunch: true,
  hook: {
    match: () => false, // default fallback when no explicit agent matches
    knownTopLevelFields: KNOWN_CLAUDE_TOP_LEVEL,
    privateFields: NO_PRIVATE_FIELDS,
    allowNullModel: false,
    sessionIdOf: (raw) => ({
      rawSessionId: raw.session_id,
      preConversation: false,
    }),
    parseSections: (raw) => parseClaudeHookSections(raw),
    extractFacts: extractClaudeHookFacts,
    capabilities: {
      // Activity is the transcript fold's to derive, not this feeder's.
      facts: ["cost", "context", "rateLimits", "effort", "sessionName"],
      actions: "pane",
    },
  },
  resumeCommand: claudeResumeCommand,
  prompt: CLAUDE_PROMPT_DRIVER,
};
