// [LAW:locality-or-seam] Antigravity CLI's transcript format plugin. Kept in
// its own dependency-minimal module so the transcript parse worker loads only
// pure line parsers without pulling in hook, prompt, or installer code.

import { rfc3339Ms } from "../utils/rfc3339.js";
import type {
  EntryActivity,
  TodoItem,
  ToolCall,
} from "../utils/transcript-activity.js";
import {
  NO_ENTRY,
  dropped,
  type LineRead,
  type TranscriptFormat,
  type UsageCounts,
} from "../utils/transcript-types.js";

type Usage =
  | { readonly kind: "counts"; readonly counts: UsageCounts }
  | { readonly kind: "none" }
  | { readonly kind: "malformed" };

const NO_USAGE: Usage = { kind: "none" };

// Antigravity CLI transcript step types written to
// `<appDataDir>/brain/<conversationId>/.system_generated/logs/transcript.jsonl`.
const ANTIGRAVITY_STEP_TYPES: ReadonlySet<string> = new Set([
  "USER_INPUT",
  "SYSTEM_MESSAGE",
  "PLANNER_RESPONSE",
  "GENERIC",
]);

const USER_REQUEST_TAG = /^\s*<USER_REQUEST>\s*/;
const LEADING_SLASH_COMMAND = /^(\/[^\s<]+)/;

function antigravitySlashCommand(content: unknown): string | undefined {
  const body = (antigravityText(content) ?? "")
    .replace(USER_REQUEST_TAG, "")
    .trimStart();
  return LEADING_SLASH_COMMAND.exec(body)?.[1];
}

// What a text field Antigravity CLI writes holds: it spells no value as an
// empty string as readily as by leaving the field out, so either is none.
export function antigravityText(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// [LAW:types-are-the-program] A step's tool calls as the reader read them, or
// why they could not be read.
type Calls =
  | {
      readonly kind: "read";
      readonly started: readonly ToolCall[];
      readonly todos: readonly TodoItem[] | undefined;
    }
  | { readonly kind: "malformed"; readonly reason: string };

// The plan an `update_steps` call states, or why it cannot be read.
function antigravityTodos(args: unknown): readonly TodoItem[] | string {
  if (typeof args !== "object" || args === null || Array.isArray(args))
    return "has an update_steps call with no arguments";
  const rawSteps = (args as { steps?: unknown }).steps;
  let steps: unknown = rawSteps;
  if (typeof rawSteps === "string") {
    try {
      steps = JSON.parse(rawSteps);
    } catch {
      return "has update_steps steps that are not JSON";
    }
  }
  if (!Array.isArray(steps)) return "has update_steps steps that are no list";
  const items: TodoItem[] = [];
  for (const raw of steps) {
    const { title, status } = (
      typeof raw === "object" && raw !== null ? raw : {}
    ) as Record<string, unknown>;
    const text = antigravityText(title);
    if (text === undefined) return "has an update_steps step with no title";
    items.push({
      text,
      active: status === "in_progress",
      done: status === "done" || status === "skipped",
    });
  }
  return items;
}

// [LAW:no-silent-failure] A tool call or plan the reader cannot read drops
// the whole step, as usage that is not numbers does, so the fold reports it
// rather than drawing the step's activity with a call missing.
function antigravityCallsOf(toolCalls: unknown, stepIndex: number): Calls {
  if (toolCalls === undefined || toolCalls === null)
    return { kind: "read", started: [], todos: undefined };
  if (!Array.isArray(toolCalls))
    return { kind: "malformed", reason: "has tool_calls that are no list" };
  const started: ToolCall[] = [];
  let todos: readonly TodoItem[] | undefined;
  for (const [i, raw] of toolCalls.entries()) {
    const { name, args } = (
      typeof raw === "object" && raw !== null ? raw : {}
    ) as Record<string, unknown>;
    const called = antigravityText(name);
    if (called === undefined)
      return { kind: "malformed", reason: "has a tool call with no name" };
    started.push({ id: `agy-step-${stepIndex + 1 + i}`, name: called });
    if (called !== "update_steps") continue;
    const plan = antigravityTodos(args);
    if (typeof plan === "string") return { kind: "malformed", reason: plan };
    todos = plan;
  }
  return { kind: "read", started, todos };
}

function antigravityUsageOf(parsed: Record<string, unknown>): Usage {
  const fields: ReadonlyArray<
    readonly [source: string, target: keyof UsageCounts]
  > = [
    ["input_tokens", "input_tokens"],
    ["output_tokens", "output_tokens"],
    ["cache_read_tokens", "cache_read_input_tokens"],
  ];
  const counts: { -readonly [K in keyof UsageCounts]: UsageCounts[K] } = {};
  for (const [source, target] of fields) {
    const value = parsed[source];
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isFinite(value))
      return { kind: "malformed" };
    counts[target] = value;
  }
  return Object.keys(counts).length === 0
    ? NO_USAGE
    : { kind: "counts", counts };
}

// [LAW:parse-dont-validate][LAW:one-source-of-truth] Parse one Antigravity CLI
// transcript step into the exact same pruned ParsedEntry every fold consumes.
// PLANNER_RESPONSE at step_index S with K tool_calls starts synthetic call ids
// `agy-step-${S+1}`..`agy-step-${S+K}`; each subsequent GENERIC step at index G
// finishes `agy-step-${G}` once appended to the log.
function parseAntigravityStep(parsed: Record<string, unknown>): LineRead {
  const type = parsed.type;
  if (typeof type !== "string" || !ANTIGRAVITY_STEP_TYPES.has(type))
    return NO_ENTRY;
  const stepIndex = parsed.step_index;
  if (typeof stepIndex !== "number" || !Number.isInteger(stepIndex))
    return dropped("has an invalid step_index");
  if (parsed.created_at === undefined || parsed.created_at === null)
    return dropped("is a message with no timestamp");
  const timestampMs =
    typeof parsed.created_at === "string" ? rfc3339Ms(parsed.created_at) : null;
  if (timestampMs === null)
    return dropped("has a timestamp that is not a date");

  switch (type) {
    case "USER_INPUT": {
      const command = antigravitySlashCommand(parsed.content);
      return {
        kind: "entry",
        entry: {
          timestampMs,
          kind: "prompt",
          message: {},
          ...(command !== undefined && { activity: { command } }),
        },
      };
    }
    case "SYSTEM_MESSAGE":
      return {
        kind: "entry",
        entry: {
          timestampMs,
          kind: "harness",
          message: {},
        },
      };
    case "GENERIC": {
      // [LAW:one-source-of-truth] Antigravity's transcript.jsonl is append-only:
      // a GENERIC step is appended once a tool call returns to the planner
      // (`status: "DONE"` for synchronous calls, or `status: "RUNNING"` when a
      // command backgrounds into an async task whose completion later arrives
      // as a SYSTEM_MESSAGE). Closing the step on every GENERIC entry prevents
      // backgrounded commands from accumulating as ghost in-flight spinners.
      return {
        kind: "entry",
        entry: {
          timestampMs,
          kind: "tool-result",
          message: {},
          activity: { finished: [`agy-step-${stepIndex}`] },
        },
      };
    }
    case "PLANNER_RESPONSE": {
      const read = antigravityUsageOf(parsed);
      if (read.kind === "malformed")
        return dropped("has usage whose counts are not numbers");
      const usage = read.kind === "counts" ? read.counts : undefined;
      // A planner step the person cancelled made none of its calls: no result
      // will ever close them, and its plan was never applied.
      const made = parsed.status === "CANCELED" ? undefined : parsed.tool_calls;
      const calls = antigravityCallsOf(made, stepIndex);
      if (calls.kind === "malformed") return dropped(calls.reason);
      const { started, todos } = calls;
      const activity: EntryActivity | undefined =
        started.length > 0 || todos !== undefined
          ? {
              ...(started.length > 0 && { started }),
              ...(todos !== undefined && { todos }),
            }
          : undefined;
      return {
        kind: "entry",
        entry: {
          timestampMs,
          kind: "response",
          message: {
            id: `agy-step-${stepIndex}`,
            model: antigravityText(parsed.model),
            usage,
            stopReason: started.length > 0 ? "tool_use" : "end_turn",
          },
          ...(activity !== undefined && { activity }),
        },
      };
    }
    default:
      return NO_ENTRY;
  }
}

export const ANTIGRAVITY_TRANSCRIPT_FORMAT: TranscriptFormat = {
  id: "antigravity",
  parse: parseAntigravityStep,
  // Gemini's implicit cache states no lifetime a session could count down.
  cache: null,
};
