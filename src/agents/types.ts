// [LAW:locality-or-seam][LAW:types-are-the-program] Shared pluggable contract
// for every coding agent that integrates with cc-candybar. Core shared and
// renderer modules consume `AgentDefinition` through `src/agents/registry.ts`
// instead of branching on agent names.

import type { PromptDriver } from "../claude-input/prompt-screen.js";
import type { HookSections } from "./hook-readers.js";

// [LAW:types-are-the-program] The fact kinds a feeder can ever supply. A
// kind missing here plus its field's absence means "this agent cannot say",
// never "measured zero" (docs/design/contracts.md, "Absence").
export const SIGHTING_FACT_KINDS = [
  "cost",
  "context",
  "rateLimits",
  "activity",
  "effort",
  "sessionName",
] as const;

export type SightingFactKind = (typeof SIGHTING_FACT_KINDS)[number];

// What clicks may ask of the agent: typed into its pane, bar-owned menu
// state only, or nothing — a display-only feed.
export type SightingActions = "none" | "menu" | "pane";

export interface SightingCapabilities {
  readonly facts: readonly SightingFactKind[];
  readonly actions: SightingActions;
}

export interface SightingFactsFailed {
  readonly cost?: string;
  readonly costMetrics?: string;
  readonly context?: string;
  readonly fiveHour?: string;
  readonly sevenDay?: string;
}

export interface SightingFacts {
  readonly costUsd?: number;
  readonly durationMs?: number;
  readonly apiDurationMs?: number;
  readonly linesAdded?: number;
  readonly linesRemoved?: number;
  readonly context?: {
    readonly windowSize: number;
    readonly usedPercentage?: number | null;
    readonly remainingPercentage?: number | null;
    readonly currentUsage?: {
      readonly inputTokens: number;
      readonly cacheCreationInputTokens: number;
      readonly cacheReadInputTokens: number;
    } | null;
  };
  readonly rateLimits?: {
    readonly fiveHour?: {
      readonly usedPercentage: number;
      readonly resetsAt: number;
    } | null;
    readonly sevenDay?: {
      readonly usedPercentage: number;
      readonly resetsAt: number;
    } | null;
  };
  readonly activity?: "busy" | "idle";
  readonly effortLevel?: string;
  readonly sessionName?: string;
}

export interface AgentHookProfile {
  // Matches a raw statusLine/hook JSON object emitted by this agent.
  match(raw: Record<string, unknown>): boolean;
  // Documented top-level keys accepted without "unknown field" warnings.
  readonly knownTopLevelFields: ReadonlySet<string>;
  // Top-level keys carrying PII that must never enter sightings or recordings.
  readonly privateFields: ReadonlySet<string>;
  // Whether `model: null` is legal before a model/conversation is active.
  readonly allowNullModel: boolean;
  // Extract (or synthesize, for pre-conversation ticks) the raw session id.
  sessionIdOf(
    raw: Record<string, unknown>,
    parentPid: number | undefined,
  ): { readonly rawSessionId: unknown; readonly preConversation: boolean };
  // Parse cost, context window, and rate-limit sections into Outcomes.
  parseSections(raw: unknown): HookSections;
  // Extract agent-specific scalar facts (effort, sessionName, activity).
  extractFacts(
    raw: Record<string, unknown>,
  ): Pick<SightingFacts, "effortLevel" | "sessionName" | "activity">;
  readonly capabilities: SightingCapabilities;
}

export interface AgentWorkspace {
  readonly project_dir: string;
  readonly added_dirs: readonly string[];
}

// [LAW:one-source-of-truth] One self-contained shared definition per coding
// agent. Adding a new agent registers one `AgentDefinition` in `registry.ts`.
export interface AgentDefinition {
  readonly id: string;
  readonly displayName: string;
  // Environment variable naming the active session in shells spawned by this
  // agent (used by `cc-candybar <renderer>`).
  readonly sessionEnvVar?: string;
  // Columns reserved by the agent's native statusline gutter.
  readonly statuslineReserve: number;
  // Whether this agent spawns the statusline client directly as its child
  // process, so the client's `ppid` names the agent process for tmux pane
  // confirmation. External multi-session feeders (e.g. muse-feed) set false.
  readonly usesParentPid: boolean;
  // Whether this agent writes Claude Code process records under
  // `~/.claude/sessions/<pid>.json`.
  readonly usesClaudeProcessRecord: boolean;
  // Whether this agent can be relaunched under the Bun attach launcher from
  // the renderer picker (juiced statusline).
  readonly supportsAttachRelaunch: boolean;
  readonly hook: AgentHookProfile;
  resumeCommand(
    workspace: AgentWorkspace,
    sessionId: string,
    configDir: string | undefined,
  ): string;
  // Supplied when `hook.capabilities.actions === "pane"`.
  readonly prompt?: PromptDriver;
}
