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
import type {
  AgentDefinition,
  ParsedHook,
  SightingFacts,
  SightingFactsFailed,
} from "../../agents/types.js";

export type { SightingFacts, SightingFactsFailed };

export interface SessionSighting {
  readonly v: 1;
  readonly sessionId: SessionId;
  readonly agent: string;
  readonly workspace: {
    readonly currentDir: string;
    readonly projectDir: string;
    readonly addedDirs: readonly string[];
  };
  // Absent while the agent has no model chosen (a tick before any
  // conversation).
  readonly model?: { readonly id: string; readonly displayName: string };
  // Whether the agent has started a conversation, or the session is still
  // the agent's process awaiting one.
  readonly conversation: "started" | "pending";
  // The agent's data directory as the session's environment names it
  // (AgentDefinition.dataDirOf), absent for the agent's default.
  readonly dataDir?: string;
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
}

// [LAW:one-source-of-truth] Which sighting failure each hook section's
// failure is: both directions of the translation read this one table. The
// list and the table are checked against each other and against every
// section, so neither can miss one.
const SECTIONS = [
  "totalCostUsd",
  "costMetrics",
  "contextWindow",
  "fiveHour",
  "sevenDay",
] as const;
const SECTION_FACT: Readonly<
  Record<(typeof SECTIONS)[number], keyof SightingFactsFailed>
> = {
  totalCostUsd: "cost",
  costMetrics: "costMetrics",
  contextWindow: "context",
  fiveHour: "fiveHour",
  sevenDay: "sevenDay",
} satisfies Record<keyof HookSections, keyof SightingFactsFailed>;

// The rate windows a sighting carries, each its own hook section.
const RATE_WINDOWS = ["fiveHour", "sevenDay"] as const;

// [LAW:effects-at-boundaries] Pure: the translation of one checked hook
// payload into a sighting. The sections and facts arrive already parsed by
// the agent's profile at the one checkpoint; a section that failed to parse is
// omitted here and reported by that checkpoint, never read as absent.
export function sightingOfHook(
  hook: RenderHookData,
  agent: AgentDefinition,
  session: {
    readonly id: SessionId;
    readonly conversation: SessionSighting["conversation"];
    readonly dataDir: string | undefined;
  },
  {
    sections,
    facts: agentFacts,
    pid: namedPid,
  }: Pick<ParsedHook, "sections" | "facts" | "pid">,
  pane?: SessionSighting["pane"],
  // The request's cwd: the workspace's current directory when the hook
  // leaves its own out.
  currentDir?: string,
  // The statusline client's parent process: the agent's own process when
  // the agent spawns the client. A feeder's stated pid wins.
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
  const rateLimits = Object.fromEntries(
    RATE_WINDOWS.flatMap((window) => {
      const section = sections[window];
      return section.kind === "ok"
        ? [
            [
              window,
              {
                usedPercentage: section.value.used_percentage,
                resetsAt: section.value.resets_at,
              },
            ],
          ]
        : [];
    }),
  );
  if (Object.keys(rateLimits).length > 0) facts.rateLimits = rateLimits;
  Object.assign(facts, agentFacts);
  // [LAW:one-source-of-truth] Each section that failed is the failure of the
  // fact it carries, named by the one table.
  const factsFailed: SightingFactsFailed = Object.fromEntries(
    SECTIONS.flatMap((section) => {
      const read = sections[section];
      return read.kind === "failed"
        ? [[SECTION_FACT[section], read.reason]]
        : [];
    }),
  );
  // [LAW:one-source-of-truth] The client's parent names the agent only when
  // the agent spawned the client; a feeder's own pid names no session, so a
  // feeder's session has the process its payload names.
  const pid =
    namedPid ??
    (agent.client.kind === "child" ? sanitizePid(reportedPid) : undefined);
  // [LAW:one-source-of-truth] Carry only extra template fields that are not
  // already modeled on the sighting itself, so identity, transcript, model id/
  // displayName, and workspace directories never exist in two places.
  const fields = passthroughFieldsOf(hook, agent.hook.privateFields);
  return {
    v: 1,
    sessionId: session.id,
    agent: agent.id,
    conversation: session.conversation,
    ...(session.dataDir !== undefined && { dataDir: session.dataDir }),
    workspace: {
      currentDir: hook.workspace.current_dir ?? currentDir ?? hook.cwd,
      projectDir: hook.workspace.project_dir,
      // [LAW:parse-dont-validate] A hook that names no added directory has
      // none: absence becomes the empty list once, here.
      addedDirs: hook.workspace.added_dirs ?? [],
    },
    // [LAW:parse-dont-validate] The checkpoint's validator admits a null model
    // as none chosen yet, and checks both strings otherwise.
    ...(hook.model !== null && {
      model: { id: hook.model.id, displayName: hook.model.display_name },
    }),
    ...(pane !== undefined && { pane }),
    ...(pid !== undefined && { pid }),
    ...(hook.transcript_path !== "" && {
      transcript: { path: hook.transcript_path },
    }),
    ...(Object.keys(facts).length > 0 && { facts }),
    ...(Object.keys(factsFailed).length > 0 && { factsFailed }),
    ...(fields !== undefined && { fields }),
  };
}

// [LAW:one-source-of-truth] Keep only raw hook fields not already owned by
// SessionSighting's typed properties (identity, transcript, model id/name,
// workspace dirs), preserving extra nested properties on model/workspace and
// any unknown top-level keys for user templates.
function passthroughFieldsOf(
  hook: RenderHookData,
  privateFields: ReadonlySet<string>,
): Readonly<Record<string, JsonValue>> | undefined {
  // [LAW:one-source-of-truth] The scalar facts (effort level, session name,
  // terminal width) are the sighting's, read by each agent's own profile, so
  // their raw spellings are not carried beside them.
  const {
    session_id: _sid,
    transcript_path: _tp,
    session_name: _name,
    terminal_width: _width,
    model: rawModel,
    workspace: rawWorkspace,
    effort: rawEffort,
    // A feeder's marker is the sighting's agent and pid.
    feeder: _feeder,
    ...rest
  } = hook as unknown as Record<string, JsonValue>;
  const extraModel = omitKeys(rawModel, ["id", "display_name"]);
  const extraWorkspace = omitKeys(rawWorkspace, [
    "current_dir",
    "project_dir",
    "added_dirs",
  ]);
  const extraEffort = omitKeys(rawEffort, ["level"]);
  const out: Record<string, JsonValue> = {
    ...Object.fromEntries(
      Object.entries(rest).filter(([key]) => !privateFields.has(key)),
    ),
    ...(extraModel !== undefined && { model: extraModel }),
    ...(extraWorkspace !== undefined && { workspace: extraWorkspace }),
    ...(extraEffort !== undefined && { effort: extraEffort }),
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
  // [LAW:parse-dont-validate] exception: the sighting crosses the renderer
  // wire, whose parse is generated from this type and spells "claims none"
  // by leaving a field out; making it required changes the contract for
  // every pairing of builds. So it is read here, once, as the empty claim.
  const facts: SightingFacts = sighting.facts ?? {};
  const factsFailed: SightingFactsFailed = sighting.factsFailed ?? {};
  const failure = (section: keyof HookSections) =>
    factsFailed[SECTION_FACT[section]];
  const outcome = <T>(
    value: T | undefined,
    reason: string | undefined,
  ): Outcome<T> =>
    reason !== undefined
      ? failed(reason, "parse")
      : value !== undefined
        ? ok(value)
        : ABSENT;
  // A window the agent says it has none of (null) is one it does not claim.
  const rateWindow = (
    window: { usedPercentage: number; resetsAt: number } | null | undefined,
    reason: string | undefined,
  ): Outcome<HookRateWindow> =>
    outcome(
      window == null
        ? undefined
        : {
            used_percentage: window.usedPercentage,
            resets_at: window.resetsAt,
          },
      reason,
    );
  // [LAW:parse-dont-validate] exception: as above, no rate limits claimed.
  const rateLimits = facts.rateLimits ?? {};
  return {
    totalCostUsd: outcome(facts.costUsd, failure("totalCostUsd")),
    costMetrics: outcome<HookCostMetrics>(
      facts.durationMs !== undefined &&
        facts.apiDurationMs !== undefined &&
        facts.linesAdded !== undefined &&
        facts.linesRemoved !== undefined
        ? {
            total_duration_ms: facts.durationMs,
            total_api_duration_ms: facts.apiDurationMs,
            total_lines_added: facts.linesAdded,
            total_lines_removed: facts.linesRemoved,
          }
        : undefined,
      failure("costMetrics"),
    ),
    contextWindow: outcome<HookContextWindow>(
      facts.context === undefined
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
      failure("contextWindow"),
    ),
    fiveHour: rateWindow(rateLimits.fiveHour, failure("fiveHour")),
    sevenDay: rateWindow(rateLimits.sevenDay, failure("sevenDay")),
  };
}

// [LAW:effects-at-boundaries] Pure: the session an agent candybar started is
// at its birth, before it reports: where it started, as the agent's own report
// will name it, its process and its pane. It has no model, transcript or facts
// until the agent's first report, which replaces it.
export function sightingOfLaunch(
  agent: Pick<AgentDefinition, "id">,
  session: {
    readonly id: SessionId;
    readonly dataDir: string | undefined;
  },
  place: { readonly projectDir: string; readonly addedDirs: readonly string[] },
  pid: number,
  pane: SessionSighting["pane"],
): SessionSighting {
  return {
    v: 1,
    sessionId: session.id,
    agent: agent.id,
    conversation: "pending",
    ...(session.dataDir !== undefined && { dataDir: session.dataDir }),
    workspace: {
      currentDir: place.projectDir,
      projectDir: place.projectDir,
      addedDirs: place.addedDirs,
    },
    pid,
    ...(pane !== undefined && { pane }),
  };
}
