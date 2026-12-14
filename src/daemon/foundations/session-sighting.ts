// The normalized session one agent feeder reports, whatever agent it speaks
// for (docs/design/contracts.md, "SessionSighting"). The daemon consumes
// sightings from here on; an agent's own feed shape — Claude Code's hook
// JSON today — is translated at its feeder's edge and named nowhere else.

import type { SessionId } from "./session-id.js";
import type { HookSections } from "./hook-sections.js";
import type { RenderHookData } from "../../utils/claude.js";
import { ABSENT, failed, ok, type Outcome } from "../../utils/outcome.js";
import type {
  HookContextWindow,
  HookCostMetrics,
  HookRateWindow,
} from "../../utils/claude.js";
import type { JsonValue } from "../../var-system/types.js";
import { sanitizePid } from "./protocol.js";
import { PRIVATE_HOOK_FIELDS, agentForHook } from "../../agents/registry.js";
import {
  SIGHTING_FACT_KINDS,
  type SightingActions,
  type SightingFactKind,
  type SightingFacts,
  type SightingFactsFailed,
} from "../../agents/types.js";

export {
  SIGHTING_FACT_KINDS,
  type SightingActions,
  type SightingFactKind,
  type SightingFacts,
  type SightingFactsFailed,
};

export interface SessionSighting {
  readonly v: 1;
  readonly sessionId: SessionId;
  readonly agent: string;
  readonly workspace: {
    readonly currentDir: string;
    readonly projectDir: string;
    readonly addedDirs?: readonly string[];
  };
  readonly model: { readonly id: string; readonly displayName: string };
  // [LAW:one-source-of-truth] A pane identity is the triple of server
  // socket, server pid and pane id (paneKey, src/tmux-hint.ts): tmux numbers
  // panes afresh in every server, so two fields would name another pane.
  readonly pane?: {
    readonly socket: string;
    readonly server: number;
    readonly paneId: string;
  };
  // The agent's own process, when the feeder can name it: the daemon's
  // source-pane confirmation confirms the pane by this process standing in
  // its foreground (tmux-source-edge.ts), as it confirms Claude's by its
  // process record.
  readonly pid?: number;
  readonly transcript?: { readonly path: string };
  readonly facts?: SightingFacts;
  readonly factsFailed?: SightingFactsFailed;
  // The agent's own fields, carried unread: templates read them as payload
  // data; the daemon never reasons from them.
  readonly fields?: Readonly<Record<string, JsonValue>>;
  readonly capabilities: {
    readonly facts: readonly SightingFactKind[];
    readonly actions: SightingActions;
  };
}

// [LAW:effects-at-boundaries] Pure: the Claude feeder's translation of one
// checked hook payload into a sighting. The sections arrive already parsed
// by the one checkpoint (hookSectionsOf); a section that failed to parse is
// omitted here and reported by that checkpoint, never read as absent.
export function sightingOfHook(
  hook: RenderHookData,
  sessionId: SessionId,
  sections: HookSections,
  pane?: SessionSighting["pane"],
  // The request's cwd: the workspace's current directory when the hook
  // leaves its own out.
  currentDir?: string,
  // The agent process a client reports beside the hook (the statusline
  // client's parent, for Claude Code): the feeder's own stated pid wins.
  reportedPid?: number,
): SessionSighting {
  const facts: { -readonly [K in keyof SightingFacts]: SightingFacts[K] } = {};
  if (sections.totalCostUsd.kind === "ok")
    facts.costUsd = sections.totalCostUsd.value;
  if (sections.costMetrics.kind === "ok") {
    facts.durationMs = sections.costMetrics.value.total_duration_ms;
    facts.apiDurationMs = sections.costMetrics.value.total_api_duration_ms;
    facts.linesAdded = sections.costMetrics.value.total_lines_added;
    facts.linesRemoved = sections.costMetrics.value.total_lines_removed;
  }
  if (sections.contextWindow.kind === "ok") {
    const window = sections.contextWindow.value;
    facts.context = {
      windowSize: window.context_window_size,
      ...(window.used_percentage !== undefined && {
        usedPercentage: window.used_percentage,
      }),
      ...(window.remaining_percentage !== undefined && {
        remainingPercentage: window.remaining_percentage,
      }),
      ...(window.current_usage !== undefined && {
        currentUsage:
          window.current_usage === null
            ? null
            : {
                inputTokens: window.current_usage.input_tokens,
                cacheCreationInputTokens:
                  window.current_usage.cache_creation_input_tokens,
                cacheReadInputTokens:
                  window.current_usage.cache_read_input_tokens,
              },
      }),
    };
  }
  const fiveHour =
    sections.fiveHour.kind === "ok"
      ? {
          usedPercentage: sections.fiveHour.value.used_percentage,
          resetsAt: sections.fiveHour.value.resets_at,
        }
      : undefined;
  const sevenDay =
    sections.sevenDay.kind === "ok"
      ? {
          usedPercentage: sections.sevenDay.value.used_percentage,
          resetsAt: sections.sevenDay.value.resets_at,
        }
      : undefined;
  if (fiveHour !== undefined || sevenDay !== undefined)
    facts.rateLimits = {
      ...(fiveHour !== undefined && { fiveHour }),
      ...(sevenDay !== undefined && { sevenDay }),
    };
  // [LAW:dataflow-not-control-flow] Resolve the agent's pluggable definition
  // once at this boundary; identity, extracted scalar facts, parent-PID
  // ownership, and capabilities all come from that one AgentDefinition.
  const rawRecord = hook as unknown as Record<string, unknown>;
  const adapter = agentForHook(rawRecord);
  Object.assign(facts, adapter.hook.extractFacts(rawRecord));
  const factsFailed: {
    -readonly [K in keyof SightingFactsFailed]: SightingFactsFailed[K];
  } = {};
  if (sections.totalCostUsd.kind === "failed")
    factsFailed.cost = sections.totalCostUsd.reason;
  if (sections.costMetrics.kind === "failed")
    factsFailed.costMetrics = sections.costMetrics.reason;
  if (sections.contextWindow.kind === "failed")
    factsFailed.context = sections.contextWindow.reason;
  if (sections.fiveHour.kind === "failed")
    factsFailed.fiveHour = sections.fiveHour.reason;
  if (sections.sevenDay.kind === "failed")
    factsFailed.sevenDay = sections.sevenDay.reason;
  const rawAgent = hook.agent as { name?: unknown; pid?: unknown } | undefined;
  const pid =
    sanitizePid(rawAgent?.pid) ??
    (adapter.usesParentPid ? sanitizePid(reportedPid) : undefined);
  // [LAW:one-source-of-truth] Carry only extra template fields that are not
  // already modeled on the sighting itself, so identity, transcript, model id/
  // displayName, and workspace directories never exist in two places.
  const fields = passthroughFieldsOf(hook);
  const rawModel = hook.model as
    | { id?: unknown; display_name?: unknown }
    | null
    | undefined;
  const modelId = typeof rawModel?.id === "string" ? rawModel.id : "";
  const modelDisplayName =
    typeof rawModel?.display_name === "string" ? rawModel.display_name : "";
  return {
    v: 1,
    sessionId,
    agent: adapter.id,
    workspace: {
      currentDir: hook.workspace.current_dir ?? currentDir ?? hook.cwd,
      projectDir: hook.workspace.project_dir,
      ...(hook.workspace.added_dirs !== undefined && {
        addedDirs: hook.workspace.added_dirs,
      }),
    },
    model: { id: modelId, displayName: modelDisplayName },
    ...(pane !== undefined && { pane }),
    ...(pid !== undefined && { pid }),
    ...(hook.transcript_path !== "" && {
      transcript: { path: hook.transcript_path },
    }),
    ...(Object.keys(facts).length > 0 && { facts }),
    ...(Object.keys(factsFailed).length > 0 && { factsFailed }),
    ...(fields !== undefined && { fields }),
    capabilities: adapter.hook.capabilities,
  };
}

// [LAW:one-source-of-truth] Keep only raw hook fields not already owned by
// SessionSighting's typed properties (identity, transcript, model id/name,
// workspace dirs), preserving extra nested properties on model/workspace and
// any unknown top-level keys for user templates.
function passthroughFieldsOf(
  hook: RenderHookData,
): Readonly<Record<string, JsonValue>> | undefined {
  const {
    session_id: _sid,
    transcript_path: _tp,
    model: rawModel,
    workspace: rawWorkspace,
    ...rest
  } = hook as unknown as Record<string, JsonValue>;
  const extraModel = omitKeys(rawModel, ["id", "display_name"]);
  const extraWorkspace = omitKeys(rawWorkspace, [
    "current_dir",
    "project_dir",
    "added_dirs",
  ]);
  const out: Record<string, JsonValue> = {
    ...Object.fromEntries(
      Object.entries(rest).filter(([k]) => !PRIVATE_HOOK_FIELDS.has(k)),
    ),
    ...(extraModel !== undefined && { model: extraModel }),
    ...(extraWorkspace !== undefined && { workspace: extraWorkspace }),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function omitKeys(
  value: JsonValue | undefined,
  keys: readonly string[],
): Record<string, JsonValue> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const skip = new Set(keys);
  const entries = Object.entries(value).filter(([k]) => !skip.has(k));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

// [LAW:one-source-of-truth] The hook sections a sighting carries, rebuilt
// from its facts: present is ok, failed is its recorded reason, and a fact
// the feeder never claimed is absent. The renderer's one reading of what a
// sighting says of cost, context and rate limits (hookSectionsError reads
// these, as it read the hook's).
export function sectionsOfSighting(sighting: SessionSighting): HookSections {
  const { facts, factsFailed } = sighting;
  const outcome = <T>(
    value: T | undefined,
    reason: string | undefined,
  ): Outcome<T> =>
    reason !== undefined
      ? failed(reason, "parse")
      : value !== undefined
        ? ok(value)
        : ABSENT;
  const rateWindow = (
    window: { usedPercentage: number; resetsAt: number } | null | undefined,
    reason: string | undefined,
  ): Outcome<HookRateWindow> =>
    outcome(
      window === undefined || window === null
        ? undefined
        : {
            used_percentage: window.usedPercentage,
            resets_at: window.resetsAt,
          },
      reason,
    );
  return {
    totalCostUsd: outcome(facts?.costUsd, factsFailed?.cost),
    costMetrics: outcome<HookCostMetrics>(
      facts?.durationMs !== undefined &&
        facts?.apiDurationMs !== undefined &&
        facts?.linesAdded !== undefined &&
        facts?.linesRemoved !== undefined
        ? {
            total_duration_ms: facts.durationMs,
            total_api_duration_ms: facts.apiDurationMs,
            total_lines_added: facts.linesAdded,
            total_lines_removed: facts.linesRemoved,
          }
        : undefined,
      factsFailed?.costMetrics,
    ),
    contextWindow: outcome<HookContextWindow>(
      facts?.context === undefined
        ? undefined
        : {
            context_window_size: facts.context.windowSize,
            ...(facts.context.usedPercentage !== undefined && {
              used_percentage: facts.context.usedPercentage,
            }),
            ...(facts.context.remainingPercentage !== undefined && {
              remaining_percentage: facts.context.remainingPercentage,
            }),
            ...(facts.context.currentUsage !== undefined && {
              current_usage:
                facts.context.currentUsage === null
                  ? null
                  : {
                      input_tokens: facts.context.currentUsage.inputTokens,
                      cache_creation_input_tokens:
                        facts.context.currentUsage.cacheCreationInputTokens,
                      cache_read_input_tokens:
                        facts.context.currentUsage.cacheReadInputTokens,
                    },
            }),
          },
      factsFailed?.context,
    ),
    fiveHour: rateWindow(facts?.rateLimits?.fiveHour, factsFailed?.fiveHour),
    sevenDay: rateWindow(facts?.rateLimits?.sevenDay, factsFailed?.sevenDay),
  };
}
