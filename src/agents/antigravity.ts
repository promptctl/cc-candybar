// [LAW:one-source-of-truth][LAW:locality-or-seam] Antigravity CLI's pluggable
// AgentDefinition, PromptDriver, and pure path/identity helpers. Everything
// Antigravity-specific on the shared side lives in this module (plus
// antigravity-transcript.ts for the lightweight parse-worker graph).

import path from "path-browserify";
import { resolveFrom } from "../utils/user-path.js";
import { claudeCommandLine } from "../claude-command-line.js";
import {
  inputBoxWith,
  type PromptDriver,
  type PromptRefusalKind,
} from "../claude-input/prompt-screen.js";
import {
  boolean,
  field,
  number,
  openFields,
  optional,
  string,
  type Read,
} from "../renderer-interface/wire-read.js";
import { ABSENT } from "../utils/outcome.js";
import type { HookRateWindow } from "../utils/claude.js";
import { KNOWN_CLAUDE_TOP_LEVEL } from "./claude-code.js";
import { readContextWindow, readingOf, within } from "./hook-readers.js";
import type { AgentDefinition, SightingFacts } from "./types.js";

export const ANTIGRAVITY_AGENT = "antigravity";
export const ANTIGRAVITY_PRODUCT = "antigravity";
export const ANTIGRAVITY_APP_DATA_DIR_ENV = "ANTIGRAVITY_APP_DATA_DIR";
export const ANTIGRAVITY_SESSION_ENV = "ANTIGRAVITY_CONVERSATION_ID";

// [LAW:single-enforcer] Detect the Antigravity CLI app data directory from
// the session's reported environment, resolved against the client's cwd —
// never from the detached daemon's own process.env.
export function detectAntigravityAppDataDir(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): string | undefined {
  const raw = (env[ANTIGRAVITY_APP_DATA_DIR_ENV] ?? "").trim();
  return raw === "" ? undefined : resolveFrom(cwd, raw);
}

// Antigravity CLI's data directory: the session's reported
// ANTIGRAVITY_APP_DATA_DIR, else the documented default
// ~/.gemini/antigravity-cli.
export function antigravityAppDataDir(
  detected: string | undefined,
  home: string,
): string {
  return detected ?? path.join(home, ".gemini", "antigravity-cli");
}

export function antigravitySettingsPath(appDataDir: string): string {
  return path.join(appDataDir, "settings.json");
}

// [LAW:single-enforcer] The single predicate distinguishing an Antigravity CLI
// statusLine payload from other hosts. Antigravity CLI sends
// `product: "antigravity"` on every statusLine invocation.
export function isAntigravityHook(raw: unknown): boolean {
  return (
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    (raw as { product?: unknown }).product === ANTIGRAVITY_PRODUCT
  );
}

// [LAW:one-source-of-truth] Antigravity CLI fires statusLine ticks before the
// user starts their first conversation, sending `session_id: ""`. Map that
// pre-conversation state to a deterministic synthetic SessionId keyed by the
// live `agy` process so startup renders cleanly and hands off once the real
// conversation UUID arrives on the same process.
const SYNTHETIC_PREFIX = "agy-pid-";
const SYNTHETIC_FALLBACK = "agy-pending";

export function antigravitySyntheticSessionId(
  parentPid: number | undefined,
): string {
  return parentPid !== undefined
    ? `${SYNTHETIC_PREFIX}${parentPid}`
    : SYNTHETIC_FALLBACK;
}

export function isSyntheticAntigravitySessionId(sessionId: string): boolean {
  return (
    sessionId === SYNTHETIC_FALLBACK || sessionId.startsWith(SYNTHETIC_PREFIX)
  );
}

// Antigravity CLI 1.5.x writes transcripts under
// `<appDataDir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`
// (default `~/.gemini/antigravity-cli/brain/...`) while its statusLine JSON
// can report `~/.gemini/antigravity/brain/<conversationId>/...` (the desktop
// app's sibling directory).
// [LAW:effects-at-boundaries] Pure over an injected existence probe: prefer
// the reported path whenever it exists, and rewrite the sibling `antigravity`
// prefix into `appDataDir` when the reported path is absent and `appDataDir`
// exists.
const ANTIGRAVITY_BRAIN_SUFFIX =
  /[/\\]\.gemini[/\\]antigravity([/\\]brain[/\\].+)$/;

export function resolveAntigravityTranscriptPath(
  reportedPath: string,
  appDataDir: string,
  exists: (filePath: string) => boolean,
): string {
  if (reportedPath === "" || exists(reportedPath)) return reportedPath;
  const match = ANTIGRAVITY_BRAIN_SUFFIX.exec(reportedPath);
  if (match === null) return reportedPath;
  if (!exists(appDataDir)) return reportedPath;
  return path.join(appDataDir, match[1]!.replace(/^[/\\]+/, ""));
}

// ─── Hook Schema, Sections & Facts ───────────────────────────────────────────

const KNOWN_ANTIGRAVITY_TOP_LEVEL: ReadonlySet<string> = new Set([
  ...KNOWN_CLAUDE_TOP_LEVEL,
  "product",
  "conversation_id",
  "conversation_title",
  "quota",
  "agent_state",
  "vcs",
  "cycle_mode",
  "sandbox",
  "subagents",
  "artifact_count",
  "plan_tier",
  "email",
  "pending_input_count",
  "tool_confirmation_pending",
  "task_count",
  "terminal_width",
]);

// `email` carries account PII and must never enter sightings or shared
// recordings.
const ANTIGRAVITY_PRIVATE_FIELDS: ReadonlySet<string> = new Set(["email"]);

const readAntigravityTotalCost: Read<number> = (value) =>
  field(openFields(value), "total_usd", number);

// Antigravity CLI reports quota buckets grouped by model family
// (`gemini-5h`/`gemini-weekly` for Gemini & Orchestrator models,
// `3p-5h`/`3p-weekly` for third-party Claude/GPT models).
const THIRD_PARTY_MODEL_RE = /\b(?:claude|gpt|o[134])\b/i;

function antigravityQuotaFamily(hook: unknown): "3p" | "gemini" {
  if (typeof hook !== "object" || hook === null || Array.isArray(hook))
    return "gemini";
  const model = (hook as { model?: unknown }).model;
  if (typeof model !== "object" || model === null || Array.isArray(model))
    return "gemini";
  const { id, display_name } = model as {
    id?: unknown;
    display_name?: unknown;
  };
  const label = `${typeof id === "string" ? id : ""} ${typeof display_name === "string" ? display_name : ""}`;
  return THIRD_PARTY_MODEL_RE.test(label) ? "3p" : "gemini";
}

// [LAW:parse-dont-validate] Pure, locale-independent RFC 3339 timestamp parser
// using Date.UTC so the shared agent registry remains 100% portable for the
// deterministic renderer bundle (no ambient Date.parse).
const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;

function parseRfc3339Seconds(text: string): number | null {
  const m = RFC3339_RE.exec(text);
  if (m === null) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  let offsetSec = 0;
  if (m[7] !== "Z") {
    const sign = m[8] === "-" ? -1 : 1;
    offsetSec = sign * (Number(m[9]) * 3600 + Number(m[10]) * 60);
  }
  const ms = Date.UTC(year, month, day, hour, minute, second);
  if (Number.isNaN(ms)) return null;
  return Math.floor(ms / 1000) - offsetSec;
}

function readAntigravityQuotaWindow(
  family: "3p" | "gemini",
  windowSuffix: "5h" | "weekly",
): Read<HookRateWindow | null> {
  return (value) => {
    const quota = openFields(value);
    const preferredKey = `${family}-${windowSuffix}`;
    const key =
      quota[preferredKey] !== undefined && quota[preferredKey] !== null
        ? preferredKey
        : Object.keys(quota).find(
            (k) =>
              (k.endsWith(`-${windowSuffix}`) || k === windowSuffix) &&
              quota[k] !== undefined &&
              quota[k] !== null,
          );
    if (key === undefined) return null;
    const bucket = field(quota, key, openFields);
    const { disabled } = optional(bucket, "disabled", boolean);
    if (disabled === true) return null;
    const { remaining_fraction } = optional(
      bucket,
      "remaining_fraction",
      number,
    );
    const { reset_time } = optional(bucket, "reset_time", string);
    // An untouched bucket (remaining_fraction: 1, no reset_time) has no active
    // window countdown — return null (ABSENT) so block/weekly stay hidden until
    // a window is actually active.
    if (remaining_fraction === undefined || reset_time === undefined)
      return null;
    const resetsAt = parseRfc3339Seconds(reset_time);
    if (resetsAt === null) return null;
    return {
      used_percentage: Math.max(
        0,
        Math.min(100, (1 - remaining_fraction) * 100),
      ),
      resets_at: resetsAt,
    };
  };
}

function parseAntigravitySections(hook: unknown) {
  const label = "Antigravity CLI's hook data";
  const family = antigravityQuotaFamily(hook);
  return {
    totalCostUsd: readingOf(
      hook,
      within("cost", readAntigravityTotalCost),
      label,
    ),
    // Antigravity CLI's cost object carries only spend (`total_usd`,
    // `subagent_usd`, `estimated`), never duration or line-change totals.
    costMetrics: ABSENT,
    contextWindow: readingOf(
      hook,
      within("context_window", readContextWindow),
      label,
    ),
    fiveHour: readingOf(
      hook,
      within("quota", readAntigravityQuotaWindow(family, "5h")),
      label,
    ),
    sevenDay: readingOf(
      hook,
      within("quota", readAntigravityQuotaWindow(family, "weekly")),
      label,
    ),
  };
}

function extractAntigravityFacts(
  raw: Record<string, unknown>,
): Pick<SightingFacts, "effortLevel" | "sessionName" | "activity"> {
  const rawModel = raw.model as { effort?: unknown } | null | undefined;
  const rawEffort = raw.effort as { level?: unknown } | undefined;
  const effortLevel =
    typeof rawEffort?.level === "string"
      ? rawEffort.level
      : typeof rawModel?.effort === "string" && rawModel.effort !== ""
        ? rawModel.effort
        : undefined;
  const sessionName =
    typeof raw.session_name === "string"
      ? raw.session_name
      : typeof raw.conversation_title === "string" &&
          raw.conversation_title !== ""
        ? raw.conversation_title
        : undefined;
  const agentState = raw.agent_state;
  const activity =
    agentState === "working" ||
    agentState === "tool_use" ||
    agentState === "reviewing"
      ? ("busy" as const)
      : agentState === "idle"
        ? ("idle" as const)
        : undefined;
  return {
    ...(effortLevel !== undefined && { effortLevel }),
    ...(sessionName !== undefined && { sessionName }),
    ...(activity !== undefined && { activity }),
  };
}

// ─── Antigravity CLI PromptDriver ────────────────────────────────────────────

const ESC = String.fromCharCode(0x1b);
const ANTIGRAVITY_PROMPT = /^>(\s|$)/;
const LEADING_ANTIGRAVITY_PROMPT_RE = new RegExp(
  `^(?:${ESC}\\[[0-9;]*m)*>(?:${ESC}\\[[0-9;]*m)*\\s*`,
);

// Antigravity CLI draws empty-prompt placeholder text wrapped in a color SGR
// sequence immediately after `> `, whereas user-typed text appears without a
// leading SGR color escape. When no ANSI capture is supplied, any
// non-whitespace text after `>` is treated as a draft.
function antigravityHasDraft(
  plainPrompt: string,
  styledPrompt: string | undefined,
): boolean {
  if (styledPrompt !== undefined) {
    const afterPrompt = styledPrompt
      .trimEnd()
      .replace(LEADING_ANTIGRAVITY_PROMPT_RE, "");
    if (afterPrompt === "") return false;
    return !afterPrompt.startsWith(`${ESC}[`);
  }
  return /^>\s*\S/u.test(plainPrompt);
}

const ANTIGRAVITY_REFUSALS: Readonly<Record<PromptRefusalKind, string>> = {
  "in-mode":
    "the Antigravity CLI pane is in tmux copy mode — leave it (q) and click again",
  stashed:
    "Antigravity CLI is holding a stashed prompt — restore or send it, then click again",
  draft:
    "Antigravity CLI has a draft in its prompt — send or clear it, then click again",
  "no-prompt":
    "Antigravity CLI is not at its prompt (a dialog or picker is open) — close it and click again",
};

export const ANTIGRAVITY_PROMPT_DRIVER: PromptDriver = {
  captureFlags: ["-p", "-e"],
  stashKey: null,
  detectPrompt: (snapshot) => {
    if (snapshot.inMode) return { kind: "in-mode" };
    const box = inputBoxWith(snapshot, ANTIGRAVITY_PROMPT);
    if (box === null) return { kind: "no-prompt" };
    return antigravityHasDraft(box.prompt, box.styledPrompt)
      ? { kind: "draft" }
      : { kind: "ready" };
  },
  refusals: ANTIGRAVITY_REFUSALS,
  preflightRefusal: (fields, line) => {
    if (fields?.tool_confirmation_pending === true)
      return `${line} was not typed: Antigravity CLI is waiting for tool confirmation — respond to the prompt and click again`;
    const vim = fields?.vim;
    const vimMode =
      vim !== null &&
      typeof vim === "object" &&
      !Array.isArray(vim) &&
      "mode" in vim
        ? vim.mode
        : undefined;
    if (typeof vimMode === "string" && vimMode !== "INSERT")
      return `${line} was not typed: Antigravity CLI is in Vim ${vimMode} mode — switch to Insert mode and click again`;
    return null;
  },
};

export const ANTIGRAVITY_AGENT_DEF: AgentDefinition = {
  id: ANTIGRAVITY_AGENT,
  displayName: "Antigravity CLI",
  sessionEnvVar: ANTIGRAVITY_SESSION_ENV,
  // Antigravity CLI renders custom statuslines flush at column 0 across the
  // full terminal width.
  statuslineReserve: 0,
  usesParentPid: true,
  usesClaudeProcessRecord: false,
  supportsAttachRelaunch: false,
  hook: {
    match: isAntigravityHook,
    knownTopLevelFields: KNOWN_ANTIGRAVITY_TOP_LEVEL,
    privateFields: ANTIGRAVITY_PRIVATE_FIELDS,
    allowNullModel: true,
    sessionIdOf: (raw, parentPid) => {
      const preConversation = raw.session_id === "";
      return {
        rawSessionId: preConversation
          ? antigravitySyntheticSessionId(parentPid)
          : raw.session_id,
        preConversation,
      };
    },
    parseSections: parseAntigravitySections,
    extractFacts: extractAntigravityFacts,
    capabilities: {
      facts: [
        "cost",
        "context",
        "rateLimits",
        "activity",
        "effort",
        "sessionName",
      ],
      actions: "pane",
    },
  },
  resumeCommand: (workspace, sessionId) => {
    const added = workspace.added_dirs.flatMap((dir) => ["--add-dir", dir]);
    return claudeCommandLine({
      dir: workspace.project_dir,
      env: [],
      program: "agy",
      args: isSyntheticAntigravitySessionId(sessionId)
        ? added
        : ["--resume", sessionId, ...added],
    });
  },
  prompt: ANTIGRAVITY_PROMPT_DRIVER,
};
