// [LAW:one-source-of-truth][LAW:locality-or-seam] Antigravity CLI's pluggable
// AgentDefinition, PromptDriver, and pure path/identity helpers. Everything
// Antigravity-specific on the shared side lives in this module (plus
// antigravity-transcript.ts for the lightweight parse-worker graph).

import { sanitizeTermExtent } from "../daemon/foundations/protocol.js";
import path from "path-browserify";
import { resolveFrom } from "../utils/user-path.js";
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
  unread,
  type Read,
} from "../renderer-interface/wire-read.js";
import { rfc3339Ms } from "../utils/rfc3339.js";
import { ABSENT, failed, ok, type Outcome } from "../utils/outcome.js";
import type { HookContextWindow, HookRateWindow } from "../utils/claude.js";
import { readContextWindow, readingOf, within } from "./hook-readers.js";
import { sessionOfProcess } from "./launch.js";
import {
  ANTIGRAVITY_TRANSCRIPT_FORMAT,
  antigravityText,
} from "./antigravity-transcript.js";
import type {
  AgentDefinition,
  AgentScalarFacts,
  SessionIdentity,
  TodayTarget,
  TranscriptListing,
} from "./types.js";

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

// Antigravity CLI writes a conversation's transcript under its own app data
// directory, `<appDataDir>/brain/<conversationId>/.system_generated/logs/
// transcript.jsonl`, while its statusLine JSON can name the desktop app's
// sibling `~/.gemini/antigravity/brain/...`, where nothing is written.
// [LAW:effects-at-boundaries] So the transcript is the brain path the hook
// names, under the session's app data directory: a function of the two
// values, which no read of the disk on each tick has to confirm.
const ANTIGRAVITY_BRAIN_SUFFIX =
  /[/\\]\.gemini[/\\]antigravity(?:-cli)?([/\\]brain[/\\].+)$/;

export function resolveAntigravityTranscriptPath(
  reportedPath: string,
  appDataDir: string,
): string {
  const match = ANTIGRAVITY_BRAIN_SUFFIX.exec(reportedPath);
  return match === null
    ? reportedPath
    : path.join(appDataDir, match[1]!.replace(/^[/\\]+/, ""));
}

// ─── Hook Schema, Sections & Facts ───────────────────────────────────────────

// The top-level keys Antigravity CLI sends, as its statusLine payloads carry
// them, and the two its readers read. Its own list, not Claude Code's: a key
// only Claude Code sends that turns up here is logged as unknown. A shared
// recording holds only these keys (src/daemon/recording-privacy.ts), so add a
// key only once what it carries is known; `email` is one, and is private.
const KNOWN_ANTIGRAVITY_TOP_LEVEL: ReadonlySet<string> = new Set([
  "hook_event_name", // cc-candybar internal
  "product",
  "version",
  "session_id",
  "conversation_id",
  "conversation_title",
  "session_name",
  "transcript_path",
  "cwd",
  "workspace",
  "model",
  "effort",
  "context_window",
  "exceeds_200k_tokens",
  "cost",
  "quota",
  "agent_state",
  "cycle_mode",
  "sandbox",
  "plan_tier",
  "vcs",
  "terminal_width",
  "vim",
  "tool_confirmation_pending",
  "subagents",
  "artifact_count",
  "task_count",
  "pending_input_count",
  "email",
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

// A session with no model chosen yet is in no family, so it has no limit.
function antigravityQuotaFamily(
  hook: Record<string, unknown>,
): "3p" | "gemini" | null {
  const { model } = hook;
  if (typeof model !== "object" || model === null || Array.isArray(model))
    return null;
  const { id, display_name } = model as {
    id?: unknown;
    display_name?: unknown;
  };
  const label = `${typeof id === "string" ? id : ""} ${typeof display_name === "string" ? display_name : ""}`;
  return THIRD_PARTY_MODEL_RE.test(label) ? "3p" : "gemini";
}

// [LAW:one-source-of-truth] A session's limits are its model family's
// buckets: another family's bucket is a different allowance, so a family
// with no bucket has no limit to show, never a stand-in's. An untouched
// bucket (no reset_time) has no window counting down. A bucket that is there
// but unreadable is the hook's failure, said on the bar.
function readAntigravityQuotaWindow(
  family: "3p" | "gemini",
  windowSuffix: "5h" | "weekly",
): Read<HookRateWindow | null> {
  return (value) => {
    const key = `${family}-${windowSuffix}`;
    const quota = openFields(value);
    if (quota[key] === undefined || quota[key] === null) return null;
    const bucket = field(quota, key, openFields);
    const { disabled } = optional(bucket, "disabled", boolean);
    const { reset_time } = optional(bucket, "reset_time", string);
    if (disabled === true || reset_time === undefined) return null;
    const remaining = field(bucket, "remaining_fraction", number);
    if (remaining < 0 || remaining > 1)
      return unread(`${key}.remaining_fraction ${remaining} is not a fraction`);
    const resetsAtMs = rfc3339Ms(reset_time);
    if (resetsAtMs === null)
      return unread(
        `${key}.reset_time ${JSON.stringify(reset_time)} is not an RFC 3339 timestamp`,
      );
    return {
      used_percentage: (1 - remaining) * 100,
      resets_at: Math.floor(resetsAtMs / 1000),
    };
  };
}

// Antigravity CLI states a context window of size 0 before its first
// conversation, when no model has a window yet: that tick has no window, and
// a ratio over it would divide by zero.
const readAntigravityContextWindow: Read<HookContextWindow | null> = (value) =>
  field(openFields(value), "context_window_size", number) === 0
    ? null
    : readContextWindow(value);

function parseAntigravitySections(hook: Record<string, unknown>) {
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
      within("context_window", readAntigravityContextWindow),
      label,
    ),
    fiveHour:
      family === null
        ? ABSENT
        : readingOf(
            hook,
            within("quota", readAntigravityQuotaWindow(family, "5h")),
            label,
          ),
    sevenDay:
      family === null
        ? ABSENT
        : readingOf(
            hook,
            within("quota", readAntigravityQuotaWindow(family, "weekly")),
            label,
          ),
  };
}

function extractAntigravityFacts(
  raw: Record<string, unknown>,
): AgentScalarFacts {
  const rawModel = raw.model as { effort?: unknown } | null | undefined;
  const rawEffort = raw.effort as { level?: unknown } | undefined;
  const effortLevel =
    antigravityText(rawEffort?.level) ?? antigravityText(rawModel?.effort);
  const sessionName =
    antigravityText(raw.session_name) ??
    antigravityText(raw.conversation_title);
  const agentState = raw.agent_state;
  const activity =
    agentState === "working" ||
    agentState === "tool_use" ||
    agentState === "reviewing"
      ? ("busy" as const)
      : agentState === "idle"
        ? ("idle" as const)
        : undefined;
  // The live width Antigravity CLI draws the statusline in, bounded as the
  // client's own measure is.
  const terminalWidth = sanitizeTermExtent(raw.terminal_width);
  const inputBlockedBy = antigravityInputBlockedBy(raw);
  return {
    ...(effortLevel !== undefined && { effortLevel }),
    ...(sessionName !== undefined && { sessionName }),
    ...(activity !== undefined && { activity }),
    ...(terminalWidth !== undefined && { terminalWidth }),
    ...(inputBlockedBy !== undefined && { inputBlockedBy }),
  };
}

// Antigravity CLI's prompt takes no typed line while a tool waits for the
// person's confirmation, or while Vim mode is on and not in Insert mode.
function antigravityInputBlockedBy(
  raw: Record<string, unknown>,
): string | undefined {
  if (raw.tool_confirmation_pending === true)
    return "Antigravity CLI is awaiting tool confirmation. Respond to the prompt, then select the control again.";
  const vim = raw.vim as { mode?: unknown } | null | undefined;
  const mode = antigravityText(vim?.mode);
  return mode !== undefined && mode !== "INSERT"
    ? `Antigravity CLI is in Vim ${mode} mode. Switch to Insert mode, then select the control again.`
    : undefined;
}

// ─── Antigravity CLI PromptDriver ────────────────────────────────────────────

const ESC = String.fromCharCode(0x1b);
const ANTIGRAVITY_PROMPT = /^>(\s|$)/;
const LEADING_ANTIGRAVITY_PROMPT_RE = new RegExp(
  `^(?:${ESC}\\[[0-9;]*m)*>(?:${ESC}\\[[0-9;]*m)*\\s*`,
);

// Antigravity CLI draws empty-prompt placeholder text wrapped in a color SGR
// sequence immediately after `> `, whereas user-typed text appears without a
// leading SGR color escape.
function antigravityHasDraft(styledPrompt: string): boolean {
  const afterPrompt = styledPrompt
    .trimEnd()
    .replace(LEADING_ANTIGRAVITY_PROMPT_RE, "");
  return afterPrompt !== "" && !afterPrompt.startsWith(`${ESC}[`);
}

const ANTIGRAVITY_REFUSALS: Readonly<Record<PromptRefusalKind, string>> = {
  "in-mode":
    "The Antigravity CLI pane is in tmux copy mode. Exit copy mode (q), then select the control again.",
  stashed:
    "Antigravity CLI has a stashed prompt. Restore or submit the stashed prompt, then select the control again.",
  draft:
    "Antigravity CLI has an unsent draft in its prompt. Submit or clear the draft, then select the control again.",
  "no-prompt":
    "Antigravity CLI is not displaying its input prompt (a dialog or picker is open). Close the dialog or picker, then select the control again.",
};

export const ANTIGRAVITY_PROMPT_DRIVER: PromptDriver = {
  stashKey: null,
  detectPrompt: (snapshot) => {
    if (snapshot.inMode) return { kind: "in-mode" };
    const box = inputBoxWith(snapshot, ANTIGRAVITY_PROMPT);
    if (box === null) return { kind: "no-prompt" };
    return antigravityHasDraft(box.styledPrompt)
      ? { kind: "draft" }
      : { kind: "ready" };
  },
  refusals: ANTIGRAVITY_REFUSALS,
};

// [LAW:types-are-the-program] Antigravity CLI ticks before the user starts a
// conversation, sending `session_id: ""`. That session is the agent process
// until a conversation id arrives on the same process; it spawns the
// statusline client, so the client's parent is that process. A pending tick
// that names no process names no session.
const ANTIGRAVITY_PENDING_PREFIX = `${ANTIGRAVITY_AGENT}-pending-`;

function antigravityIdentityOf(
  raw: Record<string, unknown>,
  parentPid: number | undefined,
): Outcome<SessionIdentity> {
  if (raw.session_id !== "")
    return ok({ rawId: raw.session_id, conversation: "started" });
  return parentPid === undefined
    ? failed(
        "Antigravity CLI sent a status update before any conversation, without identifying the sending process",
        "parse",
      )
    : ok({
        rawId: sessionOfProcess(ANTIGRAVITY_PENDING_PREFIX, parentPid),
        conversation: "pending",
      });
}

// The transcripts under Antigravity CLI's app data directory:
// `brain/<conversationId>/.system_generated/logs/transcript.jsonl`.
export function antigravityTodayTarget(appDataDir: string): TodayTarget {
  const brainDir = path.join(appDataDir, "brain");
  return {
    key: `antigravity\0${appDataDir}`,
    label: appDataDir,
    roots: [brainDir + path.sep],
    format: ANTIGRAVITY_TRANSCRIPT_FORMAT,
    transcripts: async (fs: TranscriptListing) =>
      ((await fs.readdir(brainDir)) ?? [])
        .filter((entry) => entry.isDirectory)
        .map((entry) => ({
          rawSessionId: entry.name,
          path: path.join(
            brainDir,
            entry.name,
            ".system_generated",
            "logs",
            "transcript.jsonl",
          ),
        })),
  };
}

export const ANTIGRAVITY_AGENT_DEF: AgentDefinition<typeof ANTIGRAVITY_AGENT> =
  {
    id: ANTIGRAVITY_AGENT,
    displayName: "Antigravity CLI",
    sessionVariables: {
      sessionId: ANTIGRAVITY_SESSION_ENV,
      projectDir: null,
      dataDir: ANTIGRAVITY_APP_DATA_DIR_ENV,
    },
    spawnedVariables: [],
    // Antigravity CLI renders custom statuslines flush at column 0 across the
    // full terminal width.
    statuslineReserve: 0,
    // Antigravity CLI draws the statusline right below its prompt box (3
    // rows), with nothing under it, and shows every row it prints up to its
    // whole terminal: past the rows under the prompt box it pushes the prompt
    // box off the top. So the bar is bounded to the rows under the prompt box,
    // and never hides the prompt. Measured against Antigravity CLI 1.6.1.
    statuslineFooter: { divisor: 1, kept: 3 },
    client: { kind: "child" },
    hook: {
      match: isAntigravityHook,
      knownTopLevelFields: KNOWN_ANTIGRAVITY_TOP_LEVEL,
      privateFields: ANTIGRAVITY_PRIVATE_FIELDS,
      parse: (raw, parentPid) => ({
        identity: antigravityIdentityOf(raw, parentPid),
        pid: undefined,
        sections: parseAntigravitySections(raw),
        facts: extractAntigravityFacts(raw),
      }),
    },
    actions: { kind: "pane", driver: ANTIGRAVITY_PROMPT_DRIVER },
    dataDirOf: (env, _hints, cwd) => detectAntigravityAppDataDir(env, cwd),
    transcripts: {
      format: ANTIGRAVITY_TRANSCRIPT_FORMAT,
      resolvePath: (reported, dataDir, home) =>
        resolveAntigravityTranscriptPath(
          reported,
          dataDir ?? antigravityAppDataDir(undefined, home()),
        ),
      today: (dataDir, home) =>
        ok(antigravityTodayTarget(antigravityAppDataDir(dataDir, home))),
    },
    autoCompactSettings: () => null,
    processRecordDir: () => null,
    // Gemini and the third-party models Antigravity CLI runs have windows of
    // their own sizes, which only its hook states.
    contextWindow: null,
    // `agy --resume` finds the conversation only under the app data
    // directory the session ran with, which the launch sets by
    // sessionVariables.dataDir.
    launch: {
      program: "agy",
      env: [],
      startArgs: [],
      resumeArgs: ["--resume"],
      addDirFlag: "--add-dir",
      // It takes no id to start under, and names the session its own
      // process, so it cannot restart a session in place.
      birth: { by: "process", prefix: ANTIGRAVITY_PENDING_PREFIX },
    },
  };
